/**
 * Durable conversation archive.
 *
 * Every turn, the full transcript of a thread is written as a JSON object to the
 * private `conversations` object-store bucket at `<userId>/<threadId>.json`.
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
  title?: string | null;
  updatedAt: string;
  messages: ArchivedMessage[];
};

const BUCKET = "conversations";

function objectPath(userId: string, threadId: string) {
  return `${userId}/${threadId}.json`;
}

export async function archiveThread(userId: string, threadId: string): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  const [{ data: thread }, { data: rows }] = await Promise.all([
    supabaseAdmin.from("threads").select("title, updated_at").eq("id", threadId).maybeSingle(),
    supabaseAdmin
      .from("messages")
      .select("id, role, parts, ai_message_id, created_at")
      .eq("thread_id", threadId)
      .eq("user_id", userId)
      .order("created_at", { ascending: true }),
  ]);

  const archive: ConversationArchive = {
    version: 1,
    threadId,
    userId,
    title: thread?.title ?? null,
    updatedAt: new Date().toISOString(),
    messages: (rows ?? []).map((r) => ({
      id: (r.ai_message_id as string | null) ?? (r.id as string),
      role: r.role as ArchivedMessage["role"],
      parts: (r.parts ?? []) as unknown[],
      createdAt: r.created_at as string | null,
    })),
  };

  const body = new Blob([JSON.stringify(archive)], { type: "application/json" });
  const { error } = await supabaseAdmin.storage
    .from(BUCKET)
    .upload(objectPath(userId, threadId), body, { upsert: true, contentType: "application/json" });
  if (error) console.error("[archive] upload failed", error.message);
}

export async function readArchive(userId: string, threadId: string): Promise<ConversationArchive | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin.storage.from(BUCKET).download(objectPath(userId, threadId));
  if (error || !data) return null;
  try {
    return JSON.parse(await data.text()) as ConversationArchive;
  } catch {
    return null;
  }
}

/** Re-insert archived messages that are missing from the database. */
export async function restoreThreadFromArchive(userId: string, threadId: string): Promise<ArchivedMessage[]> {
  const archive = await readArchive(userId, threadId);
  if (!archive || archive.userId !== userId || archive.messages.length === 0) return [];
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin.from("messages").upsert(
    archive.messages.map((m) => ({
      thread_id: threadId,
      user_id: userId,
      role: m.role,
      parts: m.parts as unknown as Record<string, unknown>[],
      ai_message_id: m.id,
      created_at: m.createdAt ?? new Date().toISOString(),
    })),
    { onConflict: "ai_message_id", ignoreDuplicates: true },
  );
  return archive.messages;
}
