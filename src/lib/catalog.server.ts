import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { CLOUD_PRICING, type CloudProvider } from "@/lib/cost-tables";

export type CatalogUpsert = {
  userId: string;
  workspaceId?: string | null;
  provider: string;
  layer: "bronze" | "silver" | "gold";
  objectType?: "table" | "view" | "file";
  databaseName: string;
  tableName: string;
  location?: string | null;
  columns?: unknown;
  rowCount?: number | null;
  sizeBytes?: number | null;
  connectionId?: string | null;
  runId?: string | null;
  datasetId?: string | null;
  description?: string | null;
  source?: string | null;
  externalWorkspace?: string | null;
};

export async function upsertCatalogObject(o: CatalogUpsert) {
  const { data, error } = await supabaseAdmin
    .from("catalog_objects")
    .upsert(
      {
        user_id: o.userId,
        workspace_id: o.workspaceId ?? null,
        provider: o.provider,
        layer: o.layer,
        object_type: o.objectType ?? "table",
        database_name: o.databaseName,
        table_name: o.tableName,
        location: o.location ?? null,
        columns: JSON.parse(JSON.stringify(o.columns ?? [])),
        row_count: o.rowCount ?? null,
        size_bytes: o.sizeBytes ?? null,
        connection_id: o.connectionId ?? null,
        run_id: o.runId ?? null,
        dataset_id: o.datasetId ?? null,
        ...(o.description !== undefined ? { description: o.description } : {}),
        ...(o.source !== undefined ? { source: o.source } : {}),
        ...(o.externalWorkspace !== undefined ? { external_workspace: o.externalWorkspace } : {}),
        last_loaded_at: new Date().toISOString(),
      },
      { onConflict: "workspace_id,provider,database_name,table_name" },
    )
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

export async function addLineage(params: {
  userId: string;
  workspaceId?: string | null;
  sourceObjectId?: string | null;
  sourceLabel?: string | null;
  targetObjectId: string;
  transform?: string | null;
  pipelineId?: string | null;
}) {
  await supabaseAdmin.from("lineage_edges").insert({
    user_id: params.userId,
    workspace_id: params.workspaceId ?? null,
    source_object_id: params.sourceObjectId ?? null,
    source_label: params.sourceLabel ?? null,
    target_object_id: params.targetObjectId,
    transform: params.transform ?? null,
    pipeline_id: params.pipelineId ?? null,
  });
}

export async function recordCost(params: {
  userId: string;
  workspaceId?: string | null;
  provider: string;
  category: "storage" | "query" | "etl" | "egress" | "compute";
  amountUsd: number;
  units?: Record<string, unknown>;
  loadRunId?: string | null;
  pipelineRunId?: string | null;
  objectId?: string | null;
  note?: string | null;
}) {
  await supabaseAdmin.from("cost_records").insert({
    user_id: params.userId,
    workspace_id: params.workspaceId ?? null,
    provider: params.provider,
    category: params.category,
    amount_usd: Math.round(params.amountUsd * 10000) / 10000,
    units: JSON.parse(JSON.stringify(params.units ?? {})),
    load_run_id: params.loadRunId ?? null,
    pipeline_run_id: params.pipelineRunId ?? null,
    object_id: params.objectId ?? null,
    note: params.note ?? null,
  });
}

export function storageMonthlyCost(provider: string, bytes: number) {
  const p = CLOUD_PRICING[(provider as CloudProvider) in CLOUD_PRICING ? (provider as CloudProvider) : "aws"];
  return (bytes / 1024 ** 3) * p.storage_per_gb_month;
}

export function scanCost(provider: string, bytesScanned: number) {
  const p = CLOUD_PRICING[(provider as CloudProvider) in CLOUD_PRICING ? (provider as CloudProvider) : "aws"];
  return (bytesScanned / 1024 ** 4) * p.warehouse_per_tb_scanned;
}

export async function writeAudit(params: {
  userId: string;
  workspaceId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  detail?: unknown;
}) {
  await supabaseAdmin.from("audit_log").insert({
    user_id: params.userId,
    workspace_id: params.workspaceId ?? null,
    action: params.action,
    entity: params.entity,
    entity_id: params.entityId ?? null,
    detail: JSON.parse(JSON.stringify(params.detail ?? {})),
  });
}
