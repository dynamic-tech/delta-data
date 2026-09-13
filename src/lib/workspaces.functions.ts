import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const roleSchema = z.enum(["owner", "admin", "analyst", "viewer"]);

/** Workspaces the signed-in user belongs to, plus the currently active one. */
export const listWorkspaces = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const active = await resolveWorkspace(context.supabase, context.userId);

    const { data, error } = await context.supabase
      .from("workspace_members")
      .select("role, created_at, workspaces(id, name, created_at)")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);

    const workspaces = (data ?? [])
      .map((r) => {
        const w = r.workspaces as { id: string; name: string; created_at: string } | null;
        return w ? { id: w.id, name: w.name, createdAt: w.created_at, role: r.role } : null;
      })
      .filter(Boolean) as Array<{ id: string; name: string; createdAt: string; role: string }>;

    return { workspaces, activeId: active.id, activeRole: active.role };
  });

export const createWorkspace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ name: z.string().min(1).max(80) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: ws, error } = await context.supabase
      .from("workspaces")
      .insert({ name: data.name, created_by: context.userId })
      .select("id, name")
      .single();
    if (error) throw new Error(error.message);
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error: mErr } = await supabaseAdmin
      .from("workspace_members")
      .insert({ workspace_id: ws.id, user_id: context.userId, role: "owner" });
    if (mErr) throw new Error(mErr.message);
    return ws;
  });

export const renameWorkspace = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ workspaceId: z.string().uuid(), name: z.string().min(1).max(80) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceAdmin } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceAdmin(context.supabase, context.userId, data.workspaceId);
    const { error } = await context.supabase
      .from("workspaces")
      .update({ name: data.name, updated_at: new Date().toISOString() })
      .eq("id", ws.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const workspaceTeam = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ workspaceId: z.string().uuid().optional() }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId, data.workspaceId ?? null);

    const { data: members, error } = await context.supabase
      .from("workspace_members")
      .select("id, user_id, role, created_at")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);

    // profiles has no foreign key from workspace_members, so join it in app code.
    const userIds = (members ?? []).map((m) => m.user_id);
    const { data: profiles } = userIds.length
      ? await context.supabase.from("profiles").select("id, display_name").in("id", userIds)
      : { data: [] as Array<{ id: string; display_name: string | null }> };
    const nameById = new Map((profiles ?? []).map((p) => [p.id, p.display_name]));

    const { data: invites } = await context.supabase
      .from("workspace_invites")
      .select("id, email, role, token, accepted_at, expires_at, created_at")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false });

    return {
      workspace: { id: ws.id, name: ws.name, role: ws.role },
      members: (members ?? []).map((m) => ({
        id: m.id,
        userId: m.user_id,
        role: m.role,
        joinedAt: m.created_at,
        displayName: nameById.get(m.user_id) ?? null,
        isMe: m.user_id === context.userId,
      })),

      invites: invites ?? [],
    };
  });

export const inviteMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        workspaceId: z.string().uuid().optional(),
        email: z.string().email(),
        role: roleSchema.default("analyst"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceAdmin } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceAdmin(context.supabase, context.userId, data.workspaceId ?? null);
    if (data.role === "owner") throw new Error("Ownership can only be transferred by the current owner's account.");

    const email = data.email.trim().toLowerCase();
    const { data: row, error } = await context.supabase
      .from("workspace_invites")
      .upsert(
        {
          workspace_id: ws.id,
          email,
          role: data.role,
          invited_by: context.userId,
          accepted_at: null,
          accepted_by: null,
          expires_at: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
        },
        { onConflict: "workspace_id,email" },
      )
      .select("id, email, role, token, expires_at")
      .single();
    if (error) throw new Error(error.message);

    // If that person already has an account, add them straight away.
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: existing } = await supabaseAdmin
      .from("profiles")
      .select("id")
      .eq("id", await lookupUserIdByEmail(email))
      .maybeSingle();
    if (existing) {
      await supabaseAdmin
        .from("workspace_members")
        .upsert({ workspace_id: ws.id, user_id: existing.id, role: data.role }, { onConflict: "workspace_id,user_id" });
      await supabaseAdmin
        .from("workspace_invites")
        .update({ accepted_at: new Date().toISOString(), accepted_by: existing.id })
        .eq("id", row.id);
      return { ...row, joinedImmediately: true };
    }

    return { ...row, joinedImmediately: false };
  });

async function lookupUserIdByEmail(email: string): Promise<string> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  // listUsers is paginated; the filter keeps it cheap for realistic team sizes.
  const { data } = await supabaseAdmin.auth.admin.listUsers({ page: 1, perPage: 1000 });
  const match = data?.users.find((u) => (u.email ?? "").toLowerCase() === email);
  return match?.id ?? "00000000-0000-0000-0000-000000000000";
}

export const updateMemberRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ workspaceId: z.string().uuid().optional(), memberId: z.string().uuid(), role: roleSchema }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceAdmin } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceAdmin(context.supabase, context.userId, data.workspaceId ?? null);
    if (data.role === "owner" && ws.role !== "owner") throw new Error("Only the owner can hand over ownership.");
    const { error } = await context.supabase
      .from("workspace_members")
      .update({ role: data.role })
      .eq("id", data.memberId)
      .eq("workspace_id", ws.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const removeMember = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ workspaceId: z.string().uuid().optional(), memberId: z.string().uuid() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceAdmin } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceAdmin(context.supabase, context.userId, data.workspaceId ?? null);
    const { data: member } = await context.supabase
      .from("workspace_members")
      .select("id, role, user_id")
      .eq("id", data.memberId)
      .eq("workspace_id", ws.id)
      .maybeSingle();
    if (!member) throw new Error("Member not found");
    if (member.role === "owner") throw new Error("The workspace owner cannot be removed.");
    const { error } = await context.supabase.from("workspace_members").delete().eq("id", data.memberId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const revokeInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ inviteId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("workspace_invites").delete().eq("id", data.inviteId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const acceptInvite = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ token: z.string().min(10) }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: workspaceId, error } = await context.supabase.rpc("accept_workspace_invite", {
      _token: data.token,
    });
    if (error) throw new Error(error.message);
    return { workspaceId: workspaceId as string };
  });
