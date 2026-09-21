import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { requireWorkspaceAdmin, requireWorkspaceWrite, resolveWorkspace } from "@/lib/workspace.server";

export const listPlans = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("architecture_plans")
      .select("id, title, cloud, pattern, tier, created_at, cost_estimate")
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const getPlan = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: plan, error } = await context.supabase
      .from("architecture_plans")
      .select("*")
      .eq("id", data.id)
      .single();
    if (error) throw new Error(error.message);
    const { data: artifacts } = await context.supabase
      .from("generated_artifacts")
      .select("id, kind, filename, content, created_at")
      .eq("plan_id", data.id)
      .order("created_at", { ascending: false });
    return { plan, artifacts: artifacts ?? [] };
  });

/** Saves an edited architecture diagram back onto the plan so it persists. */
export const savePlanDiagram = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ id: z.string().uuid(), diagram: z.string().max(40000) }).parse(d),
  )
  .handler(async ({ data, context }) => {
    await requireWorkspaceWrite(context.supabase, context.userId);
    const body = data.diagram.includes("```") ? data.diagram : `\`\`\`mermaid\n${data.diagram.trim()}\n\`\`\``;
    const { error } = await context.supabase
      .from("architecture_plans")
      .update({ diagram_md: body })
      .eq("id", data.id);
    if (error) throw new Error(error.message);
    return { saved: true, diagram_md: body };
  });

export const listConnections = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("cloud_connections")
      .select(
        "id, provider, label, region, credential_hint, status, scope, user_id, created_at, tenant_id, subscription_id",
      )
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const createConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        provider: z.enum(["aws", "gcp", "azure"]),
        label: z.string().min(1).max(80),
        region: z.string().max(40).optional(),
        credentialHint: z.string().max(200).optional(),
        scope: z.enum(["workspace", "user"]).default("workspace"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    // Shared set-ups need admin rights; personal ones only need write access.
    const ws =
      data.scope === "workspace"
        ? await requireWorkspaceAdmin(context.supabase, context.userId)
        : await requireWorkspaceWrite(context.supabase, context.userId);
    const { data: row, error } = await context.supabase
      .from("cloud_connections")
      .insert({
        user_id: context.userId,
        workspace_id: ws.id,
        provider: data.provider,
        label: data.label,
        region: data.region ?? null,
        credential_hint: data.credentialHint ?? null,
        scope: data.scope,
        status: "configured",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const deleteConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("cloud_connections").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** How many shared / personal provider set-ups exist, against the 10 limit. */
export const connectionQuota = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data } = await context.supabase
      .from("cloud_connections")
      .select("scope, user_id")
      .eq("workspace_id", ws.id);
    const rows = data ?? [];
    return {
      limit: 10,
      workspace: rows.filter((r) => r.scope === "workspace").length,
      user: rows.filter((r) => r.scope === "user" && r.user_id === context.userId).length,
      role: ws.role,
    };
  });
