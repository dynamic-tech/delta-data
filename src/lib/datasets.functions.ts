import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { requireWorkspaceWrite } from "@/lib/workspace.server";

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
