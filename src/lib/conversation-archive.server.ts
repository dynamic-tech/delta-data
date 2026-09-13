/**
 * Durable conversation archive.
 *
 * Every turn, the full transcript of a thread is written as a JSON object to the
 * private `conversations` object-store bucket at `<workspaceId>/<threadId>.json`
 * (legacy archives live at `<userId>/<threadId>.json` and are still read).
 * The database rows stay the primary source of truth; the archive guarantees the
 * conversation (and its tool-call context) is preserved indefinitely and can be
 * restored if a row is ever missing.
 */

export type ArchivedMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  parts: unknown[];
  createdAt?: string | null;
};

export type ConversationArchive = {
  version: 1;
  threadId: string;
  userId: string;
  workspaceId?: string | null;
  title?: string | null;
  updatedAt: string;
  messages: ArchivedMessage[];
};

const BUCKET = "conversations";

function objectPath(scope: string, threadId: string) {
  return `${scope}/${threadId}.json`;
}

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
    .order("created_at", { ascending: true });

  const archive: ConversationArchive = {
    version: 1,
    threadId,
    userId: thread.user_id as string,
    workspaceId: (thread.workspace_id as string | null) ?? null,
    title: thread.title ?? null,
    updatedAt: new Date().toISOString(),
    messages: (rows ?? []).map((r) => ({
      id: (r.ai_message_id as string | null) ?? (r.id as string),
      role: r.role as ArchivedMessage["role"],
      parts: (r.parts ?? []) as unknown[],
      createdAt: r.created_at as string | null,
    })),
  };

  const body = new Blob([JSON.stringify(archive)], { type: "application/json" });
  const scope = archive.workspaceId ?? archive.userId;
  const { error } = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(objectPath(scope, threadId), body, { upsert: true, contentType: "application/json" });
  if (error) console.error("[archive] upload failed", error.message);
}

export async function readArchive(threadId: string): Promise<ConversationArchive | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const thread = await threadScope(threadId);
  if (!thread) return null;

  const scopes = [thread.workspace_id as string | null, thread.user_id as string].filter(Boolean) as string[];
  for (const scope of scopes) {
    const { data } = await supabaseAdmin.storage.from(BUCKET).download(objectPath(scope, threadId));
    if (data) {
      try {
        return JSON.parse(await data.text()) as ConversationArchive;
      } catch {
        /* try next scope */
      }
    }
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
