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

export const loadThreadMessages = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ threadId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows, error } = await context.supabase
      .from("messages")
      .select("id, role, parts, ai_message_id, created_at")
      .eq("thread_id", data.threadId)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);

    // If the durable archive holds more of the conversation than the database
    // (e.g. rows were lost), restore from it and return the fuller transcript.
    if (!rows || rows.length === 0) {
      const { restoreThreadFromArchive } = await import("@/lib/conversation-archive.server");
      const restored = await restoreThreadFromArchive(data.threadId);
      return restored.map((m) => ({
        id: m.id,
        role: m.role,
        parts: m.parts as Array<{ type: string; text?: string }>,
      }));
    }

    const { readArchive } = await import("@/lib/conversation-archive.server");
    const archive = await readArchive(data.threadId);
    if (archive && archive.messages.length > rows.length) {
      await (
        await import("@/lib/conversation-archive.server")
      ).restoreThreadFromArchive(data.threadId);
      return archive.messages.map((m) => ({
        id: m.id,
        role: m.role,
        parts: m.parts as Array<{ type: string; text?: string }>,
      }));
    }

    return rows.map((r) => ({
      id: (r.ai_message_id as string | null) ?? (r.id as string),
      role: r.role as "user" | "assistant" | "system",
      parts: r.parts as unknown as Array<{ type: string; text?: string }>,
    }));
  });
