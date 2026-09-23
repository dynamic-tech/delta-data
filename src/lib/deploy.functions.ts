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
        format: z.enum(["terraform", "yaml", "both"]).default("terraform"),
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
      .select("id, provider, mode, status, error, project_name, external_ref, resources, started_at, finished_at, load_run_id, pipeline_id, needs_fix, verify_deadline_at, verified_at, last_checked_at")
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

/** Re-runs a previous deployment with the same target, connection and source. */
export const restartDeployment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { data: prev, error } = await context.supabase
      .from("cloud_deployments")
      .select("id, workspace_id, connection_id, load_run_id, pipeline_id")
      .eq("id", data.id)
      .single();
    if (error) throw new Error(error.message);
    if (prev.workspace_id !== ws.id) throw new Error("That deployment belongs to another workspace.");
    if (!prev.connection_id) throw new Error("This deployment has no cloud account attached — deploy again from the run page.");
    const { executeDeployment } = await import("@/lib/deploy/apply.server");
    return executeDeployment({
      sb: context.supabase,
      userId: context.userId,
      workspaceId: ws.id,
      connectionId: prev.connection_id,
      ...(prev.load_run_id ? { loadRunId: prev.load_run_id } : {}),
      ...(prev.pipeline_id ? { pipelineId: prev.pipeline_id } : {}),
    });
  });

/** Reads the deployment's real status and resource names straight from the provider. */
export const inspectDeployment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { inspectDeployment: inspect } = await import("@/lib/deploy/describe.server");
    return inspect({
      sb: context.supabase,
      userId: context.userId,
      workspaceId: ws.id,
      deploymentId: data.id,
    });
  });

/** Validates the generated deployment code without deploying it. */
export const validateDeployment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        deploymentId: z.string().uuid().optional(),
        loadRunId: z.string().uuid().optional(),
        pipelineId: z.string().uuid().optional(),
        format: z.enum(["terraform", "yaml", "both"]).default("terraform"),
      })
      .refine((v) => v.deploymentId || v.loadRunId || v.pipelineId, { message: "A deployment, run or pipeline is required" })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { validateDeployFiles, validationSummary } = await import("@/lib/deploy/validate");

    let files: Array<{ filename: string; content: string }> = [];
    if (data.deploymentId) {
      const { data: dep, error } = await context.supabase
        .from("cloud_deployments")
        .select("files, workspace_id")
        .eq("id", data.deploymentId)
        .single();
      if (error) throw new Error(error.message);
      if (dep.workspace_id !== ws.id) throw new Error("That deployment belongs to another workspace.");
      files = Array.isArray(dep.files) ? (dep.files as typeof files) : [];
    } else {
      const { buildDeployPackageFor } = await import("@/lib/deploy/build.server");
      const pkg = await buildDeployPackageFor(context.supabase, context.userId, ws.id, {
        ...(data.loadRunId ? { loadRunId: data.loadRunId } : {}),
        ...(data.pipelineId ? { pipelineId: data.pipelineId } : {}),
        format: data.format,
      });
      files = pkg.files;
    }

    const report = validateDeployFiles(files);
    if (data.deploymentId) {
      await context.supabase.from("cloud_deployments").update({ validation: report as never }).eq("id", data.deploymentId);
    }
    return { ...report, summary: validationSummary(report) };
  });

/**
 * Diagnoses a failed deployment: re-validates the generated code and asks the
 * model for the most likely cause and the fix.
 */
export const diagnoseDeployment = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data: dep, error } = await context.supabase
      .from("cloud_deployments")
      .select("id, workspace_id, provider, mode, status, error, project_name, external_ref, resources, files, started_at")
      .eq("id", data.id)
      .single();
    if (error) throw new Error(error.message);
    if (dep.workspace_id !== ws.id) throw new Error("That deployment belongs to another workspace.");

    const { validateDeployFiles, validationSummary } = await import("@/lib/deploy/validate");
    const files = Array.isArray(dep.files) ? (dep.files as Array<{ filename: string; content: string }>) : [];
    const validation = validateDeployFiles(files);
    await context.supabase.from("cloud_deployments").update({ validation: validation as never }).eq("id", dep.id);

    const { data: events } = await context.supabase
      .from("cloud_deployment_events")
      .select("step, level, message, created_at")
      .eq("deployment_id", dep.id)
      .order("created_at", { ascending: true });
    const log = (events ?? [])
      .filter((e) => e.level !== "info")
      .slice(-25)
      .map((e) => `[${e.level}] ${e.step}: ${e.message}`)
      .join("\n");

    const resources = Array.isArray(dep.resources)
      ? (dep.resources as Array<Record<string, unknown>>)
          .map((r) => `${String(r["name"] ?? r["id"] ?? "?")} (${String(r["type"] ?? r["kind"] ?? "?")}) — ${String(r["state"] ?? r["status"] ?? "unknown")}`)
          .join("\n")
      : "";

    const context_ = [
      `Provider: ${dep.provider} (${dep.mode})`,
      `Project: ${dep.project_name ?? "?"}`,
      `Reference: ${dep.external_ref ?? "none"}`,
      `Recorded failure: ${dep.error ?? "none"}`,
      `Code validation: ${validationSummary(validation)}`,
      validation.issues.length ? `Validation issues:\n${validation.issues.map((i) => `${i.level} ${i.file}: ${i.message}`).join("\n")}` : "",
      resources ? `Resources reported by the provider:\n${resources}` : "Provider reported no resources.",
      log ? `Deployment log (warnings and errors):\n${log}` : "",
    ]
      .filter(Boolean)
      .join("\n\n")
      .slice(0, 12000);

    const apiKey = process.env["LOVABLE_API_KEY"];
    const fallback = {
      cause: dep.error ?? "The provider never confirmed the resources.",
      steps: [
        validation.ok
          ? "The generated code passed validation, so the blocker is in the cloud account: check permissions, quotas and the subscription."
          : "Fix the validation problems listed above, then deploy again.",
        "Confirm the account's directory and subscription are the intended ones on the Cloud connections page.",
        "Press Redeploy once the blocker is cleared.",
      ],
    };
    if (!apiKey) return { validation, summary: validationSummary(validation), diagnosis: fallback };

    try {
      const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Lovable-API-Key": apiKey },
        body: JSON.stringify({
          model: "google/gemini-2.5-flash",
          messages: [
            {
              role: "system",
              content:
                "You diagnose failed cloud infrastructure deployments (AWS CloudFormation, Azure ARM/Synapse, Google Cloud). " +
                'Return ONLY JSON: {"cause": string, "steps": string[]}. The cause is one plain sentence. ' +
                "steps is 2–5 concrete actions, each one sentence, ordered, naming the exact permission, setting or value to change. " +
                "Never invent resource names. Never suggest deploying into Microsoft's own directory.",
            },
            { role: "user", content: `A deployment failed. Diagnose it.\n\n${context_}` },
          ],
          temperature: 0.2,
          max_tokens: 500,
        }),
      });
      if (!res.ok) return { validation, summary: validationSummary(validation), diagnosis: fallback };
      const body = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = body.choices?.[0]?.message?.content ?? "";
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      const parsed = JSON.parse(json) as { cause?: string; steps?: unknown };
      const steps = Array.isArray(parsed.steps) ? parsed.steps.map((s) => String(s)).filter(Boolean).slice(0, 5) : [];
      if (!parsed.cause || steps.length === 0) return { validation, summary: validationSummary(validation), diagnosis: fallback };
      return { validation, summary: validationSummary(validation), diagnosis: { cause: String(parsed.cause), steps } };
    } catch {
      return { validation, summary: validationSummary(validation), diagnosis: fallback };
    }
  });

