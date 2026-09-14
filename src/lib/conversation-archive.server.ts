/**
 * Durable conversation archive (chunked JSON objects, v2).
 *
 * Every turn, the full transcript of a thread is written to the private
 * `conversations` object-store bucket as a set of JSON objects:
 *
 *   <scope>/<threadId>.json              — manifest (metadata + chunk index)
 *   <scope>/<threadId>/chunk-0001.json   — up to CHUNK_SIZE messages each
 *
 * where <scope> is the workspace id (legacy archives live at
 * <userId>/<threadId>.json in the old single-file v1 format and are still read).
 *
 * The database rows power fast listing and ordering; the chunked archive is the
 * durable source of truth — every message (including Delta's replies and tool
 * context) is preserved indefinitely as parseable JSON and can be restored if a
 * row is ever missing.
 */

import {
  assembleMessages,
  buildManifest,
  chunkPath,
  isManifest,
  manifestPath,
  splitIntoChunks,
  type ArchivedMessage,
  type ArchiveManifest,
  type ChunkFile,
  type ConversationArchiveV1,
  CHUNK_SIZE,
} from "./archive-chunks";

export type { ArchivedMessage } from "./archive-chunks";
export type ConversationArchive = ConversationArchiveV1;

const BUCKET = "conversations";

async function threadScope(threadId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("threads")
    .select("title, updated_at, user_id, workspace_id")
    .eq("id", threadId)
    .maybeSingle();
  return data ?? null;
}

export async function archiveThread(threadId: string): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const thread = await threadScope(threadId);
  if (!thread) return;

  const { data: rows } = await supabaseAdmin
    .from("messages")
    .select("id, role, parts, ai_message_id, created_at")
    .eq("thread_id", threadId)
    .order("seq", { ascending: true });

  const messages: ArchivedMessage[] = (rows ?? []).map((r) => ({
    id: (r.ai_message_id as string | null) ?? (r.id as string),
    role: r.role as ArchivedMessage["role"],
    parts: (r.parts ?? []) as unknown[],
    createdAt: r.created_at as string | null,
  }));

  const scope = (thread.workspace_id as string | null) ?? (thread.user_id as string);
  const { chunks, files } = splitIntoChunks(scope, threadId, messages, CHUNK_SIZE);
  const manifest = buildManifest({
    threadId,
    userId: thread.user_id as string,
    workspaceId: (thread.workspace_id as string | null) ?? null,
    title: thread.title ?? null,
    updatedAt: new Date().toISOString(),
    messageCount: messages.length,
    chunks,
  });

  const upload = (path: string, value: unknown) =>
    supabaseAdmin.storage
      .from(BUCKET)
      .upload(path, new Blob([JSON.stringify(value)], { type: "application/json" }), {
        upsert: true,
        contentType: "application/json",
      });

  const results = await Promise.all([
    upload(manifestPath(scope, threadId), manifest),
    ...files.map((f) => upload(chunkPath(scope, threadId, f.index), f)),
  ]);
  const failed = results.find((r) => r.error);
  if (failed?.error) console.error("[archive] upload failed", failed.error.message);
}

async function downloadJson(scope: string, path: string): Promise<unknown | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin.storage.from(BUCKET).download(path);
  if (!data) return null;
  try {
    return JSON.parse(await data.text());
  } catch {
    return null;
  }
}

export async function readArchive(threadId: string): Promise<ConversationArchiveV1 | null> {
  const thread = await threadScope(threadId);
  if (!thread) return null;

  const scopes = [thread.workspace_id as string | null, thread.user_id as string].filter(
    Boolean,
  ) as string[];

  for (const scope of scopes) {
    const raw = await downloadJson(scope, manifestPath(scope, threadId));
    if (!raw) continue;

    // v2: manifest + chunk files → reassemble into the v1 shape callers use.
    if (isManifest(raw)) {
      const manifest: ArchiveManifest = raw;
      const files = (
        await Promise.all(
          manifest.chunks.map((c) => downloadJson(scope, c.path) as Promise<ChunkFile | null>),
        )
      ).filter((f): f is ChunkFile => !!f);
      return {
        version: 1,
        threadId: manifest.threadId,
        userId: manifest.userId,
        workspaceId: manifest.workspaceId ?? null,
        title: manifest.title ?? null,
        updatedAt: manifest.updatedAt,
        messages: assembleMessages(manifest, files),
      };
    }

    // v1: single-file archive.
    const v1 = raw as ConversationArchiveV1;
    if (Array.isArray(v1.messages)) return v1;
  }
  return null;
}

/** Re-insert archived messages that are missing from the database. */
export async function restoreThreadFromArchive(threadId: string): Promise<ArchivedMessage[]> {
  const archive = await readArchive(threadId);
  if (!archive || archive.messages.length === 0) return [];
  const thread = await threadScope(threadId);
  if (!thread) return [];
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin.from("messages").upsert(
    archive.messages.map((m) => ({
      thread_id: threadId,
      user_id: thread.user_id as string,
      workspace_id: (thread.workspace_id as string | null) ?? null,
      role: m.role,
      parts: m.parts as never,
      ai_message_id: m.id,
      created_at: m.createdAt ?? new Date().toISOString(),
    })),
    { onConflict: "ai_message_id", ignoreDuplicates: true },
  );
  return archive.messages;
}
