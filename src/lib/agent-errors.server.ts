/** Records an agent failure so admins can review it. Never throws. */
export async function logAgentError(entry: {
  userId?: string | null;
  threadId?: string | null;
  workspaceId?: string | null;
  source?: string;
  message: string;
  detail?: Record<string, unknown>;
}) {
  try {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    await supabaseAdmin.from("agent_errors").insert({
      user_id: entry.userId ?? null,
      thread_id: entry.threadId ?? null,
      workspace_id: entry.workspaceId ?? null,
      source: entry.source ?? "chat",
      message: entry.message.slice(0, 4000),
      detail: (entry.detail ?? {}) as never,
    });
  } catch (err) {
    console.error("[agent-errors] could not record error", err);
  }
}
