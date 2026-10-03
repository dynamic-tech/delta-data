/**
 * Active-workspace resolution.
 *
 * The browser stores the active workspace in a `delta_ws` cookie (set by the
 * workspace switcher). Server functions resolve it here, always validating that
 * the caller is really a member, and fall back to the user's first workspace.
 */
import { getRequest } from "@tanstack/react-start/server";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

export const WORKSPACE_COOKIE = "delta_ws";

export type WorkspaceRole = Database["public"]["Enums"]["workspace_role"];
type Client = SupabaseClient<Database>;

const WRITE_ROLES: WorkspaceRole[] = ["owner", "admin", "analyst"];
const ADMIN_ROLES: WorkspaceRole[] = ["owner", "admin"];

function cookieWorkspaceId(): string | null {
  try {
    const headers = getRequest()?.headers;
    const fromHeader = headers?.get("x-delta-workspace");
    if (fromHeader) return fromHeader;
    const raw = headers?.get("cookie");
    if (!raw) return null;
    for (const part of raw.split(";")) {
      const [k, ...v] = part.trim().split("=");
      if (k === WORKSPACE_COOKIE) return decodeURIComponent(v.join("=")) || null;
    }
  } catch {
    /* no request context */
  }
  return null;
}

export type ActiveWorkspace = { id: string; role: WorkspaceRole; name: string };

/** Resolve (and verify membership of) the workspace this request acts on. */
export async function resolveWorkspace(
  supabase: Client,
  userId: string,
  explicitId?: string | null,
): Promise<ActiveWorkspace> {
  const { data: memberships, error } = await supabase
    .from("workspace_members")
    .select("workspace_id, role, created_at, workspaces(name)")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) throw new Error(error.message);

  const rows = memberships ?? [];
  const wanted = explicitId ?? cookieWorkspaceId();
  const match = (wanted && rows.find((r) => r.workspace_id === wanted)) || rows[0];

  if (!match) {
    // Every account gets a personal workspace on signup; heal the rare gap.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: ws, error: wsErr } = await supabaseAdmin
      .from("workspaces")
      .insert({ name: "My workspace", created_by: userId })
      .select("id, name")
      .single();
    if (wsErr || !ws) throw new Error(wsErr?.message ?? "Could not create a workspace");
    await supabaseAdmin.from("workspace_members").insert({ workspace_id: ws.id, user_id: userId, role: "owner" });
    return { id: ws.id, role: "owner", name: ws.name };
  }

  const name = (match.workspaces as { name?: string } | null)?.name ?? "Workspace";
  return { id: match.workspace_id, role: match.role as WorkspaceRole, name };
}

/** Resolve the workspace and require write (owner/admin/analyst) permission. */
export async function requireWorkspaceWrite(
  supabase: Client,
  userId: string,
  explicitId?: string | null,
): Promise<ActiveWorkspace> {
  const ws = await resolveWorkspace(supabase, userId, explicitId);
  if (!WRITE_ROLES.includes(ws.role)) {
    throw new Error("You have view-only access to this workspace. Ask an admin for analyst access.");
  }
  return ws;
}

/** Resolve the workspace and require admin (owner/admin) permission. */
export async function requireWorkspaceAdmin(
  supabase: Client,
  userId: string,
  explicitId?: string | null,
): Promise<ActiveWorkspace> {
  const ws = await resolveWorkspace(supabase, userId, explicitId);
  if (!ADMIN_ROLES.includes(ws.role)) {
    throw new Error("Only workspace owners and admins can do this.");
  }
  return ws;
}

/** Workspace of a specific record, for admin-client (service role) code paths. */
export async function workspaceOfThread(threadId: string): Promise<{ workspaceId: string | null; userId: string } | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("threads")
    .select("workspace_id, user_id")
    .eq("id", threadId)
    .maybeSingle();
  if (!data) return null;
  return { workspaceId: data.workspace_id as string | null, userId: data.user_id as string };
}
