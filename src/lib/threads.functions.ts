import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

export const listThreads = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data, error } = await context.supabase
      .from("threads")
      .select("id, title, updated_at, created_at, user_id")
      .eq("workspace_id", ws.id)
      .order("updated_at", { ascending: false })
      .limit(200);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const createThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ title: z.string().optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { data: row, error } = await context.supabase
      .from("threads")
      .insert({ user_id: context.userId, workspace_id: ws.id, title: data.title ?? "New conversation" })
      .select("id, title, updated_at, created_at")
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const renameThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid(), title: z.string().min(1).max(200) }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("threads")
      .update({ title: data.title, updated_at: new Date().toISOString() })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteThread = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("threads").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Messages returned per page when a conversation is loaded in chunks. */
export const MESSAGE_PAGE_SIZE = 60;

type LoadedMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  parts: Array<{ type: string; text?: string }>;
};

export type ThreadMessagePage = {
  messages: LoadedMessage[];
  hasMore: boolean;
  oldestSeq: number | null;
};

export const loadThreadMessages = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        threadId: z.string().uuid(),
        before: z.number().int().positive().optional(),
        limit: z.number().int().min(5).max(500).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }): Promise<ThreadMessagePage> => {
    const limit = data.limit ?? MESSAGE_PAGE_SIZE;

    // Newest-first window so long conversations load the tail immediately and
    // earlier chunks are fetched on demand.
    let query = context.supabase
      .from("messages")
      .select("id, role, parts, ai_message_id, created_at, seq")
      .eq("thread_id", data.threadId)
      .order("seq", { ascending: false })
      .limit(limit + 1);
    if (data.before != null) query = query.lt("seq", data.before);

    const { data: rows, error } = await query;
    if (error) throw new Error(error.message);

    const found = rows ?? [];
    const hasMore = found.length > limit;
    const window = (hasMore ? found.slice(0, limit) : found).slice().reverse();

    const map = (r: (typeof found)[number]): LoadedMessage => ({
      id: (r.ai_message_id as string | null) ?? (r.id as string),
      role: r.role as "user" | "assistant" | "system",
      parts: r.parts as unknown as Array<{ type: string; text?: string }>,
    });

    const fromArchive = (messages: Array<{ id: string; role: string; parts: unknown }>) => {
      const tail = messages.slice(Math.max(0, messages.length - limit));
      return {
        messages: tail.map((m) => ({
          id: m.id,
          role: m.role as "user" | "assistant" | "system",
          parts: m.parts as Array<{ type: string; text?: string }>,
        })),
        hasMore: false,
        oldestSeq: null,
      };
    };

    // Only the first page consults the durable archive; later pages are pure
    // database windows keyed off the sequence cursor.
    if (data.before == null) {
      if (found.length === 0) {
        const { restoreThreadFromArchive } = await import("@/lib/conversation-archive.server");
        const restored = await restoreThreadFromArchive(data.threadId);
        return fromArchive(restored);
      }
      if (!hasMore) {
        const { readArchive, restoreThreadFromArchive } = await import(
          "@/lib/conversation-archive.server"
        );
        const archive = await readArchive(data.threadId);
        if (archive && archive.messages.length > window.length) {
          await restoreThreadFromArchive(data.threadId);
          return fromArchive(archive.messages);
        }
      }
    }

    return {
      messages: window.map(map),
      hasMore,
      oldestSeq: window.length > 0 ? Number(window[0].seq) : null,
    };
  });
