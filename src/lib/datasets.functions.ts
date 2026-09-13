import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { requireWorkspaceWrite } from "@/lib/workspace.server";
import type { ColumnStat, QualityIssue } from "@/lib/profiling";

const SampleRow = z.record(z.string(), z.any());

export const createDataset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        threadId: z.string().uuid().nullable().optional(),
        name: z.string().min(1),
        sourceType: z.enum(["upload", "described", "cloud"]),
        storagePath: z.string().nullable().optional(),
        sizeBytes: z.number().int().nonnegative().nullable().optional(),
        rowCount: z.number().int().nonnegative().nullable().optional(),
        columnCount: z.number().int().nonnegative().nullable().optional(),
        sampleRows: z.array(SampleRow).max(50).nullable().optional(),
        description: z.string().nullable().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { data: row, error } = await context.supabase
      .from("datasets")
      .insert({
        user_id: context.userId,
        workspace_id: ws.id,
        thread_id: data.threadId ?? null,
        name: data.name,
        source_type: data.sourceType,
        storage_path: data.storagePath ?? null,
        size_bytes: data.sizeBytes ?? null,
        row_count: data.rowCount ?? null,
        column_count: data.columnCount ?? null,
        sample_rows: data.sampleRows ?? null,
        description: data.description ?? null,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

export const listDatasets = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ threadId: z.string().uuid().optional() }).parse(d ?? {}),
  )
  .handler(async ({ data, context }) => {
    let q = context.supabase
      .from("datasets")
      .select("id, name, source_type, size_bytes, row_count, column_count, created_at, thread_id")
      .order("created_at", { ascending: false })
      .limit(100);
    if (data.threadId) q = q.eq("thread_id", data.threadId);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return rows ?? [];
  });

/**
 * Every dataset in the active workspace with its latest profile, stored sample
 * rows, catalogued warehouse objects and the pipelines built from it. Powers the
 * dataset explorer inside the catalog page.
 */
export const catalogDatasets = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data: datasets, error } = await context.supabase
      .from("datasets")
      .select("id, name, source_type, size_bytes, row_count, column_count, created_at, description, sample_rows")
      .order("created_at", { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);

    const ids = (datasets ?? []).map((d) => d.id);
    if (ids.length === 0) return [];

    const [{ data: profiles }, { data: pipelines }, { data: objects }] = await Promise.all([
      context.supabase
        .from("dataset_profiles")
        .select("dataset_id, column_stats, quality_issues, created_at")
        .in("dataset_id", ids)
        .order("created_at", { ascending: false }),
      context.supabase
        .from("pipelines")
        .select("id, name, provider, dataset_id, enabled, last_run_at")
        .in("dataset_id", ids),
      context.supabase
        .from("catalog_objects")
        .select("id, dataset_id, layer, provider, database_name, table_name, row_count")
        .in("dataset_id", ids),
    ]);

    const latest = new Map<string, { column_stats: unknown; quality_issues: unknown }>();
    for (const p of profiles ?? []) if (!latest.has(p.dataset_id)) latest.set(p.dataset_id, p);

    return (datasets ?? []).map((d) => ({
      ...d,
      columnStats: (latest.get(d.id)?.column_stats ?? []) as ColumnStat[],
      qualityIssues: (latest.get(d.id)?.quality_issues ?? []) as QualityIssue[],
      pipelines: (pipelines ?? []).filter((p) => p.dataset_id === d.id),
      objects: (objects ?? []).filter((o) => o.dataset_id === d.id),
    }));
  });

export const getDataset = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("datasets")
      .select("*")
      .eq("id", data.id)
      .single();
    if (error) throw new Error(error.message);
    const { data: profile } = await context.supabase
      .from("dataset_profiles")
      .select("*")
      .eq("dataset_id", data.id)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    return { dataset: row, profile };
  });

export const saveProfile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        datasetId: z.string().uuid(),
        columnStats: z.array(z.any()),
        qualityIssues: z.array(z.any()).default([]),
        cleaningProposals: z.array(z.any()).default([]),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: row, error } = await context.supabase
      .from("dataset_profiles")
      .insert({
        dataset_id: data.datasetId,
        user_id: context.userId,
        workspace_id: (await requireWorkspaceWrite(context.supabase, context.userId)).id,
        column_stats: data.columnStats,
        quality_issues: data.qualityIssues,
        cleaning_proposals: data.cleaningProposals,
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return row;
  });
