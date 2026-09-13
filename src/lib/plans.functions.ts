import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { requireWorkspaceAdmin } from "@/lib/workspace.server";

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

export const listConnections = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("cloud_connections")
      .select("id, provider, label, region, credential_hint, status, created_at")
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
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("cloud_connections")
      .insert({
        user_id: context.userId,
        workspace_id: (await requireWorkspaceAdmin(context.supabase, context.userId)).id,
        provider: data.provider,
        label: data.label,
        region: data.region ?? null,
        credential_hint: data.credentialHint ?? null,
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
