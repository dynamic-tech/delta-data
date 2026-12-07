import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "./naming";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { runAwsLoad } from "./aws.server";
import { runGcpLoad } from "./gcp.server";
import { runAzureLoad } from "./azure.server";
import { sanitizeName, type ColumnDef, type LoadResult, type LoadTarget, type Provider } from "./types";
import { readDatasetFile } from "@/lib/public-dataset.server";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function toJson(value: unknown): any {
  return JSON.parse(JSON.stringify(value ?? null));
}

function inferColumns(profile: unknown, sampleRows: unknown): ColumnDef[] {
  const stats = (profile as Array<Record<string, unknown>> | null) ?? null;
  if (stats && stats.length > 0) {
    return stats.map((s) => {
      const t = String(s.inferredType ?? "string");
      const type: ColumnDef["type"] = t === "numeric" || t === "float" ? "float" : t === "integer" ? "integer" : t === "boolean" ? "boolean" : t === "timestamp" ? "timestamp" : "string";
      return { name: sanitizeName(String(s.name ?? "col")), type };
    });
  }
  const rows = (sampleRows as Array<Record<string, unknown>> | null) ?? [];
  const first = rows[0] ?? {};
  return Object.keys(first).map((k) => ({ name: sanitizeName(k), type: "string" as const }));
}

export async function executeLoadRun(params: {
  userId: string;
  workspaceId?: string | null;
  datasetId: string;
  connectionId: string;
  planId?: string | null;
  threadId?: string | null;
  target?: LoadTarget;
}) {
  const admin = supabaseAdmin;

  const { data: dataset, error: dsErr } = await admin
    .from("datasets")
    .select("*")
    .eq("id", params.datasetId)
    .maybeSingle();
  if (dsErr || !dataset) throw new Error("Dataset not found");
  const workspaceId = params.workspaceId ?? (dataset.workspace_id as string | null);
  if (params.workspaceId && dataset.workspace_id && dataset.workspace_id !== params.workspaceId) {
    throw new Error("Dataset belongs to another workspace");
  }

  const { data: connection } = await admin
    .from("cloud_connections")
    .select("*")
    .eq("id", params.connectionId)
    .maybeSingle();
  if (!connection) throw new Error("Cloud connection not found");

  const { loadCredentials } = await import("@/lib/crypto/credentials.server");
  const cred = await loadCredentials(params.connectionId, { workspaceId });
  if (!cred) throw new Error("No credentials stored for this connection. Add them on the Cloud connections page.");

  const provider = connection.provider as Provider;
  assertResourceNames(cred, CLOUD_RESOURCE_FIELDS);
  assertResourceNames(params.target ?? {}, CLOUD_RESOURCE_FIELDS);

  const { data: run, error: runErr } = await admin
    .from("load_runs")
    .insert({
      user_id: params.userId,
      workspace_id: workspaceId,
      dataset_id: params.datasetId,
      connection_id: params.connectionId,
      plan_id: params.planId ?? null,
      thread_id: params.threadId ?? null,
      provider,
      status: "running",
      target: toJson(params.target ?? {}),
    })
    .select("id")
    .single();
  if (runErr || !run) throw new Error(runErr?.message ?? "Could not start run");

  const log = async (
    step: string,
    message: string,
    opts?: { level?: "info" | "warn" | "error"; detail?: unknown },
  ) => {
    await admin.from("load_run_events").insert({
      run_id: run.id,
      user_id: params.userId,
      workspace_id: workspaceId,
      step,
      level: opts?.level ?? "info",
      message,
      detail: toJson(opts?.detail ?? null),
    });
  };

  try {
    await log("start", `Starting ${provider.toUpperCase()} load for "${dataset.name}"`);

    if (!dataset.storage_path) {
      throw new Error("This dataset has no stored file. Upload it or import its public download link before executing a load.");
    }
    await log("source", `Fetching source file from workspace storage`);
    const source = await readDatasetFile(admin, dataset.storage_path);
    const bytes = source.bytes;

    const { data: profile } = await admin
      .from("dataset_profiles")
      .select("column_stats")
      .eq("dataset_id", params.datasetId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();

    const columns = inferColumns(profile?.column_stats ?? null, dataset.sample_rows);
    if (columns.length === 0) throw new Error("Could not determine a column schema for this dataset");
    await log("schema", `Resolved ${columns.length} columns`, { detail: columns });

    const fileName = source.name;
    const target: LoadTarget = {
      bucket: params.target?.bucket || `delta${params.userId.replace(/-/g, "").slice(0, 8)}`,
      prefix: params.target?.prefix || "bronze",
      database: params.target?.database || "delta_bronze",
      table: params.target?.table || sanitizeName(dataset.name),
      region: params.target?.region || connection.region || undefined,
    };

    // Live-load validation: prove the credentials can authenticate and write
    // a throwaway object into the exact target before touching real data.
    await log("preflight", "Validating credentials with a temporary object write/read/delete");
    const { preflightConnection } = await import("./preflight.server");
    try {
      const pre = await preflightConnection({
        provider,
        credentials: cred,
        target,
      });
      for (const s of pre.steps) {
        await log(`preflight:${s.step}`, s.message, { level: s.ok ? "info" : "warn" });
      }
    } catch (preErr) {
      const e = preErr as Error & { steps?: Array<{ step: string; ok: boolean; message: string }> };
      for (const s of e.steps ?? []) {
        await log(`preflight:${s.step}`, s.message, { level: s.ok ? "info" : "error" });
      }
      throw new Error(`Preflight validation failed before any data was written: ${e.message}`);
    }

    const input = {
      credentials: cred,
      target,
      file: { name: fileName, bytes, contentType: "text/csv" },
      columns,
      log,
    };

    let result: LoadResult;
    if (provider === "aws") result = await runAwsLoad(input);
    else if (provider === "gcp") result = await runGcpLoad(input);
    else if (provider === "azure") result = await runAzureLoad(input);
    else throw new Error(`Unsupported provider ${provider}`);

    await admin
      .from("load_runs")
      .update({
        status: "succeeded",
        finished_at: new Date().toISOString(),
        target: toJson({ ...target, ...result }),
      })
      .eq("id", run.id);

    let catalogObjectId: string | null = null;
    try {
      const { upsertCatalogObject, addLineage, recordCost, storageMonthlyCost, writeAudit } = await import(
        "@/lib/catalog.server"
      );
      catalogObjectId = await upsertCatalogObject({
        userId: params.userId,
        workspaceId,
        provider,
        layer: "bronze",
        databaseName: target.database!,
        tableName: target.table!,
        location: result.location,
        columns,
        rowCount: dataset.row_count ?? null,
        sizeBytes: dataset.size_bytes ?? bytes.byteLength,
        connectionId: params.connectionId,
        runId: run.id,
        datasetId: params.datasetId,
      });
      await addLineage({
        userId: params.userId,
        workspaceId,
        sourceLabel: `source:${dataset.name}`,
        targetObjectId: catalogObjectId,
        transform: "raw load (bronze, untransformed)",
      });
      await recordCost({
        userId: params.userId,
        workspaceId,
        provider,
        category: "storage",
        amountUsd: storageMonthlyCost(provider, dataset.size_bytes ?? bytes.byteLength),
        units: { bytes: dataset.size_bytes ?? bytes.byteLength, basis: "monthly" },
        loadRunId: run.id,
        objectId: catalogObjectId,
        note: "Directional monthly object-storage cost for the landed file",
      });
      await writeAudit({
        userId: params.userId,
        workspaceId,
        action: "load.execute",
        entity: "load_run",
        entityId: run.id,
        detail: { provider, target },
      });
      await log("catalog", `Registered ${target.database}.${target.table} in the catalog (bronze)`);
    } catch (catErr) {
      await log("catalog", `Catalog registration skipped: ${catErr instanceof Error ? catErr.message : catErr}`, {
        level: "warn",
      });
    }

    return { runId: run.id, status: "succeeded" as const, catalogObjectId, ...result };

  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await log("error", message, { level: "error" });
    await admin
      .from("load_runs")
      .update({ status: "failed", error: message, finished_at: new Date().toISOString() })
      .eq("id", run.id);
    return { runId: run.id, status: "failed" as const, error: message };
  }
}
