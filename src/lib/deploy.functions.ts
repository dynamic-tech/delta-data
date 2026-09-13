import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

/**
 * Builds the full Terraform project + CLI script for a completed live load
 * (and its generated medallion pipeline, when one exists).
 */
export const generateDeploymentPackage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        loadRunId: z.string().uuid().optional(),
        pipelineId: z.string().uuid().optional(),
      })
      .refine((v) => v.loadRunId || v.pipelineId, { message: "loadRunId or pipelineId is required" })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { buildDeployPackageFor } = await import("@/lib/deploy/build.server");
    return buildDeployPackageFor(context.supabase, context.userId, ws.id, data);
  });

/** Deploy the generated infrastructure straight into the selected cloud account. */
export const deployToProvider = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        connectionId: z.string().uuid(),
        loadRunId: z.string().uuid().optional(),
        pipelineId: z.string().uuid().optional(),
      })
      .refine((v) => v.loadRunId || v.pipelineId, { message: "loadRunId or pipelineId is required" })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { executeDeployment } = await import("@/lib/deploy/apply.server");
    return executeDeployment({
      sb: context.supabase,
      userId: context.userId,
      workspaceId: ws.id,
      connectionId: data.connectionId,
      ...(data.loadRunId ? { loadRunId: data.loadRunId } : {}),
      ...(data.pipelineId ? { pipelineId: data.pipelineId } : {}),
    });
  });

export const listDeployments = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("cloud_deployments")
      .select("id, provider, mode, status, error, project_name, external_ref, resources, started_at, finished_at, load_run_id, pipeline_id")
      .order("started_at", { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const getDeployment = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: deployment, error } = await context.supabase
      .from("cloud_deployments")
      .select("*")
      .eq("id", data.id)
      .single();
    if (error) throw new Error(error.message);
    const { data: events } = await context.supabase
      .from("cloud_deployment_events")
      .select("id, step, level, message, created_at")
      .eq("deployment_id", data.id)
      .order("created_at", { ascending: true });
    return { deployment, events: events ?? [] };
  });

export const refreshDeployment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { refreshDeploymentStatus } = await import("@/lib/deploy/apply.server");
    return refreshDeploymentStatus({
      sb: context.supabase,
      userId: context.userId,
      workspaceId: ws.id,
      deploymentId: data.id,
    });
  });
