import { assertResourceNames } from "@/lib/cloud/naming";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { requireWorkspaceWrite } from "@/lib/workspace.server";

/* ---------------------------------- Catalog --------------------------------- */

export const listCatalog = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: objects, error } = await context.supabase
      .from("catalog_objects")
      .select("*")
      .order("layer", { ascending: true })
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    const { data: edges } = await context.supabase
      .from("lineage_edges")
      .select("id, source_object_id, source_label, target_object_id, transform, pipeline_id");
    return { objects: objects ?? [], edges: edges ?? [] };
  });

export const getCatalogObject = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: object, error } = await context.supabase
      .from("catalog_objects")
      .select("*")
      .eq("id", data.id)
      .single();
    if (error) throw new Error(error.message);
    const { data: upstream } = await context.supabase
      .from("lineage_edges")
      .select("*")
      .eq("target_object_id", data.id);
    const { data: downstream } = await context.supabase
      .from("lineage_edges")
      .select("*")
      .eq("source_object_id", data.id);
    return { object, upstream: upstream ?? [], downstream: downstream ?? [] };
  });

/* --------------------------------- Pipelines -------------------------------- */

const measureSchema = z.object({
  column: z.string(),
  agg: z.enum(["sum", "avg", "min", "max", "count", "count_distinct"]),
  alias: z.string().optional(),
});

export const listPipelines = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("pipelines")
      .select("*")
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const getPipeline = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: pipeline, error } = await context.supabase.from("pipelines").select("*").eq("id", data.id).single();
    if (error) throw new Error(error.message);
    const { data: runs } = await context.supabase
      .from("pipeline_runs")
      .select("*")
      .eq("pipeline_id", data.id)
      .order("started_at", { ascending: false })
      .limit(20);
    const { data: checks } = await context.supabase.from("quality_checks").select("*").eq("pipeline_id", data.id);
    const runIds = (runs ?? []).map((r) => r.id);
    const { data: results } = runIds.length
      ? await context.supabase.from("quality_results").select("*").in("pipeline_run_id", runIds)
      : { data: [] };
    return { pipeline, runs: runs ?? [], checks: checks ?? [], results: results ?? [] };
  });

export const createPipeline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        bronzeObjectId: z.string().uuid(),
        name: z.string().optional(),
        silverDatabase: z.string().optional(),
        goldDatabase: z.string().optional(),
        dedupeKeys: z.array(z.string()).optional(),
        orderBy: z.string().nullable().optional(),
        dimensions: z.array(z.string()).optional(),
        measures: z.array(measureSchema).optional(),
        incrementalMode: z.enum(["full_refresh", "merge", "append"]).optional(),
        mergeKeys: z.array(z.string()).optional(),
        watermarkColumn: z.string().nullable().optional(),
        scheduleCron: z.string().nullable().optional(),
        planId: z.string().uuid().nullable().optional(),
        threadId: z.string().uuid().nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    assertResourceNames(data, ["silverDatabase", "goldDatabase"]);
    const { generatePipeline } = await import("@/lib/pipelines/runner.server");
    return generatePipeline({ userId: context.userId, workspaceId: ws.id, ...data });
  });

/** Build a full medallion pipeline straight from an uploaded dataset. */
export const createPipelineFromDataset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        datasetId: z.string().uuid(),
        provider: z.enum(["aws", "gcp", "azure"]),
        connectionId: z.string().uuid().nullable().optional(),
        name: z.string().optional(),
        bronzeDatabase: z.string().optional(),
        bronzeTable: z.string().optional(),
        bucket: z.string().optional(),
        prefix: z.string().optional(),
        silverDatabase: z.string().optional(),
        goldDatabase: z.string().optional(),
        dedupeKeys: z.array(z.string()).optional(),
        orderBy: z.string().nullable().optional(),
        dimensions: z.array(z.string()).optional(),
        measures: z.array(measureSchema).optional(),
        incrementalMode: z.enum(["full_refresh", "merge", "append"]).optional(),
        mergeKeys: z.array(z.string()).optional(),
        watermarkColumn: z.string().nullable().optional(),
        scheduleCron: z.string().nullable().optional(),
        planId: z.string().uuid().nullable().optional(),
        threadId: z.string().uuid().nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    if (data.scheduleCron) {
      const { isValidCron } = await import("@/lib/pipelines/cron");
      if (!isValidCron(data.scheduleCron)) throw new Error("Invalid schedule — use a 5-field cron expression.");
    }
    assertResourceNames(data, ["bucket", "bronzeDatabase", "bronzeTable", "silverDatabase", "goldDatabase"]);
    const { generatePipelineFromDataset } = await import("@/lib/pipelines/runner.server");
    const pipeline = await generatePipelineFromDataset({ userId: context.userId, workspaceId: ws.id, ...data });
    return { id: pipeline.id as string, name: pipeline.name as string, provider: pipeline.provider as string };
  });



export const runPipelineNow = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ pipelineId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { runPipeline } = await import("@/lib/pipelines/runner.server");
    return runPipeline({
      userId: context.userId,
      workspaceId: ws.id,
      pipelineId: data.pipelineId,
      trigger: "manual",
    });
  });

export const updateSchedule = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        pipelineId: z.string().uuid(),
        scheduleCron: z.string().nullable(),
        enabled: z.boolean(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { nextCronDate, isValidCron } = await import("@/lib/pipelines/cron");
    if (data.scheduleCron && !isValidCron(data.scheduleCron)) throw new Error("Invalid cron expression");
    const { error } = await context.supabase
      .from("pipelines")
      .update({
        schedule_cron: data.scheduleCron,
        enabled: data.enabled && Boolean(data.scheduleCron),
        next_run_at:
          data.enabled && data.scheduleCron ? nextCronDate(data.scheduleCron).toISOString() : null,
        updated_at: new Date().toISOString(),
      })
      .eq("id", data.pipelineId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deletePipeline = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("pipelines").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/* ---------------------------------- Quality --------------------------------- */

export const addQualityCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        pipelineId: z.string().uuid(),
        objectId: z.string().uuid().nullable().optional(),
        name: z.string().min(1),
        kind: z.enum(["not_null", "unique", "accepted_range", "row_count_min", "freshness"]),
        columnName: z.string().nullable().optional(),
        config: z.record(z.string(), z.any()).optional(),
        severity: z.enum(["warn", "error"]).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("quality_checks")
      .insert({
        user_id: context.userId,
        workspace_id: (await requireWorkspaceWrite(context.supabase, context.userId)).id,
        pipeline_id: data.pipelineId,
        object_id: data.objectId ?? null,
        name: data.name,
        kind: data.kind,
        column_name: data.columnName ?? null,
        config: data.config ?? {},
        severity: data.severity ?? "warn",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: row.id };
  });

export const deleteQualityCheck = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("quality_checks").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/* -------------------------------- Governance -------------------------------- */

export const governanceOverview = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const [{ data: costs }, { data: roles }, { data: audit }, { data: objects }] = await Promise.all([
      context.supabase.from("cost_records").select("*").order("occurred_at", { ascending: false }).limit(500),
      context.supabase.from("user_roles").select("role"),
      context.supabase.from("audit_log").select("*").order("created_at", { ascending: false }).limit(50),
      context.supabase.from("catalog_objects").select("id, provider, layer, database_name, table_name, size_bytes, row_count, last_loaded_at"),
    ]);

    const byProvider: Record<string, number> = {};
    const byCategory: Record<string, number> = {};
    for (const c of costs ?? []) {
      byProvider[c.provider] = (byProvider[c.provider] ?? 0) + Number(c.amount_usd);
      byCategory[c.category] = (byCategory[c.category] ?? 0) + Number(c.amount_usd);
    }

    const { buildOptimizations } = await import("@/lib/governance");
    const recommendations = buildOptimizations(objects ?? [], costs ?? []);

    return {
      costs: costs ?? [],
      byProvider,
      byCategory,
      total: Object.values(byProvider).reduce((a, b) => a + b, 0),
      roles: (roles ?? []).map((r) => r.role),
      audit: audit ?? [],
      recommendations,
    };
  });

export const claimAdminRole = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { count } = await supabaseAdmin
      .from("user_roles")
      .select("id", { count: "exact", head: true })
      .eq("user_id", context.userId);
    if ((count ?? 0) > 0) return { ok: true, note: "Roles already assigned" };
    // Only the very first admin can be claimed; later admins are granted by an admin.
    const { count: admins } = await supabaseAdmin
      .from("user_roles")
      .select("id", { count: "exact", head: true })
      .eq("role", "admin");
    if ((admins ?? 0) > 0) throw new Error("An admin already exists — ask them to grant you access.");
    const { error } = await supabaseAdmin
      .from("user_roles")
      .insert({ user_id: context.userId, role: "admin" });
    if (error) throw new Error(error.message);
    return { ok: true };
  });
