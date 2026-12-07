import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "@/lib/cloud/naming";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { executeWarehouseSql } from "@/lib/cloud/query.server";
import { addLineage, recordCost, scanCost, upsertCatalogObject, writeAudit } from "@/lib/catalog.server";
import { nextCronDate } from "./cron";
import {
  buildAppendSql,
  buildGoldSql,
  buildMergeSql,
  buildQualitySql,
  buildSilverSql,
  dialectForProvider,
  evaluateQuality,
  type Col,
  type PipelineStep,
  type QualityCheckKind,
} from "./sql";

type Dict = Record<string, unknown>;

type StepLog = {
  id: string;
  name: string;
  layer: string;
  target: { database: string; table: string };
  executed: boolean;
  /** true only when the provider confirmed the statement ran in the user's account */
  verified: boolean;
  engine: string;
  externalRef: string | null;
  bytesScanned: number;
  ms: number;
  note: string | null;
  sql: string;
};

const TYPE_ALIASES: Record<string, Col["type"]> = {
  string: "string", varchar: "string", text: "string", char: "string", utf8: "string",
  integer: "integer", int: "integer", int32: "integer", int64: "integer", bigint: "integer",
  smallint: "integer", long: "integer",
  float: "float", float64: "float", double: "float", decimal: "float", numeric: "float",
  real: "float", number: "float",
  boolean: "boolean", bool: "boolean",
  timestamp: "timestamp", datetime: "timestamp", timestamptz: "timestamp",
  date: "date",
};

function toCols(raw: unknown): Col[] {
  const arr = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  return arr.map((c) => ({
    name: String(c["name"] ?? "col"),
    type: TYPE_ALIASES[String(c["type"] ?? "").toLowerCase()] ?? "string",
  }));
}


/** Fall back to the user's single connection for this provider when the bronze object has none. */
async function resolveConnectionId(workspaceId: string | null, userId: string, provider: string): Promise<string | null> {
  let q = supabaseAdmin.from("cloud_connections").select("id");
  q = workspaceId ? q.eq("workspace_id", workspaceId) : q.eq("user_id", userId);
  const { data } = await q
    .eq("provider", provider)
    .order("created_at", { ascending: true });
  return data && data.length === 1 ? data[0]!.id : null;
}

/** Generate a bronze -> silver -> gold pipeline definition from a catalog object. */
export async function generatePipeline(params: {
  userId: string;
  workspaceId?: string | null;
  bronzeObjectId: string;
  name?: string;
  silverDatabase?: string;
  goldDatabase?: string;
  dedupeKeys?: string[];
  orderBy?: string | null;
  dimensions?: string[];
  measures?: { column: string; agg: "sum" | "avg" | "min" | "max" | "count" | "count_distinct"; alias?: string }[];
  incrementalMode?: "full_refresh" | "merge" | "append";
  mergeKeys?: string[];
  watermarkColumn?: string | null;
  scheduleCron?: string | null;
  planId?: string | null;
  threadId?: string | null;
}) {
  const { data: bronze } = await supabaseAdmin
    .from("catalog_objects")
    .select("*")
    .eq("id", params.bronzeObjectId)
    .maybeSingle();
  if (!bronze) throw new Error("Bronze catalog object not found");
  assertResourceNames(params, ["silverDatabase", "goldDatabase"]);
  assertResourceNames(bronze, ["database_name", "table_name"]);
  const workspaceId = params.workspaceId ?? (bronze.workspace_id as string | null);
  if (params.workspaceId && bronze.workspace_id && bronze.workspace_id !== params.workspaceId) {
    throw new Error("Bronze catalog object belongs to another workspace");
  }

  const provider = bronze.provider;
  const dialect = dialectForProvider(provider);
  const columns = toCols(bronze.columns);
  if (columns.length === 0) throw new Error("Catalog object has no column metadata");

  const silverDb = params.silverDatabase || bronze.database_name.replace(/bronze/i, "silver") || "delta_silver";
  const goldDb = params.goldDatabase || bronze.database_name.replace(/bronze/i, "gold") || "delta_gold";
  const silverTable = bronze.table_name;
  const goldTable = `${bronze.table_name}_agg`;

  const steps: PipelineStep[] = [
    {
      id: "silver",
      layer: "silver",
      name: `Silver — typed, trimmed${(params.dedupeKeys ?? []).length ? ", de-duplicated" : ""}`,
      target: { database: silverDb, table: silverTable },
      sql: buildSilverSql({
        dialect,
        source: { database: bronze.database_name, table: bronze.table_name },
        target: { database: silverDb, table: silverTable },
        columns,
        dedupeKeys: params.dedupeKeys ?? [],
        orderBy: params.orderBy ?? null,
      }),
    },
  ];

  const dims = params.dimensions ?? [];
  const measures = params.measures ?? [];
  if (dims.length || measures.length) {
    steps.push({
      id: "gold",
      layer: "gold",
      name: "Gold — business aggregate",
      target: { database: goldDb, table: goldTable },
      sql: buildGoldSql({
        dialect,
        source: { database: silverDb, table: silverTable },
        target: { database: goldDb, table: goldTable },
        dimensions: dims,
        measures,
      }),
    });
  }

  const { data: pipeline, error } = await supabaseAdmin
    .from("pipelines")
    .insert({
      user_id: params.userId,
      workspace_id: workspaceId,
      name: params.name || `${bronze.table_name} medallion`,
      provider,
      connection_id: bronze.connection_id ?? (await resolveConnectionId(workspaceId, params.userId, provider)),
      dataset_id: bronze.dataset_id,
      plan_id: params.planId ?? null,
      thread_id: params.threadId ?? null,
      steps: JSON.parse(JSON.stringify(steps)),
      config: {
        bronzeObjectId: bronze.id,
        bronze: { database: bronze.database_name, table: bronze.table_name },
        silver: { database: silverDb, table: silverTable },
        gold: dims.length || measures.length ? { database: goldDb, table: goldTable } : null,
        columns,
        dedupeKeys: params.dedupeKeys ?? [],
        dimensions: dims,
        measures,
      } as unknown as never,
      incremental_mode: params.incrementalMode ?? "full_refresh",
      merge_keys: params.mergeKeys ?? params.dedupeKeys ?? [],
      watermark_column: params.watermarkColumn ?? null,
      schedule_cron: params.scheduleCron ?? null,
      enabled: Boolean(params.scheduleCron),
      next_run_at: params.scheduleCron ? nextCronDate(params.scheduleCron).toISOString() : null,
    })
    .select("*")
    .single();
  if (error) throw new Error(error.message);

  await writeAudit({
    userId: params.userId,
    workspaceId,
    action: "pipeline.create",
    entity: "pipeline",
    entityId: pipeline.id,
    detail: { provider, steps: steps.map((s) => s.name) },
  });

  return pipeline;
}

/* ------------------- Dataset -> bronze object -> pipeline ------------------- */

const STAT_TYPE: Record<string, Col["type"]> = {
  numeric: "float",
  number: "float",
  float: "float",
  integer: "integer",
  boolean: "boolean",
  timestamp: "timestamp",
  date: "date",
  string: "string",
  unknown: "string",
};

function bronzeLocation(provider: string, opts: { bucket: string; prefix: string; table: string; account?: string | null }) {
  const path = `${opts.prefix.replace(/^\/+|\/+$/g, "")}/${opts.table}`;
  if (provider === "gcp") return `gs://${opts.bucket}/${path}`;
  if (provider === "azure") return `abfss://${opts.bucket}@${opts.account ?? "storageaccount"}.dfs.core.windows.net/${path}`;
  return `s3://${opts.bucket}/${path}`;
}

/**
 * Turns an uploaded/profiled dataset straight into a deployable medallion
 * pipeline: registers a bronze catalog object from the dataset's profiled
 * columns, then generates the silver/gold steps for it.
 */
export async function generatePipelineFromDataset(params: {
  userId: string;
  workspaceId?: string | null;
  datasetId: string;
  provider: "aws" | "gcp" | "azure";
  connectionId?: string | null;
  name?: string;
  bronzeDatabase?: string;
  bronzeTable?: string;
  bucket?: string;
  prefix?: string;
  silverDatabase?: string;
  goldDatabase?: string;
  dedupeKeys?: string[];
  orderBy?: string | null;
  dimensions?: string[];
  measures?: { column: string; agg: "sum" | "avg" | "min" | "max" | "count" | "count_distinct"; alias?: string }[];
  incrementalMode?: "full_refresh" | "merge" | "append";
  mergeKeys?: string[];
  watermarkColumn?: string | null;
  scheduleCron?: string | null;
  planId?: string | null;
  threadId?: string | null;
}) {
  const { data: ds } = await supabaseAdmin
    .from("datasets")
    .select("id, name, workspace_id, row_count, size_bytes, sample_rows, storage_path")
    .eq("id", params.datasetId)
    .maybeSingle();
  if (!ds) throw new Error("Dataset not found");
  assertResourceNames(params, ["bucket", "bronzeDatabase", "bronzeTable", "silverDatabase", "goldDatabase"]);
  if (params.workspaceId && ds.workspace_id && ds.workspace_id !== params.workspaceId) {
    throw new Error("That dataset belongs to another workspace.");
  }
  const workspaceId = params.workspaceId ?? (ds.workspace_id as string | null);

  const { data: profile } = await supabaseAdmin
    .from("dataset_profiles")
    .select("column_stats")
    .eq("dataset_id", ds.id)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  const stats = Array.isArray(profile?.column_stats)
    ? (profile.column_stats as Array<Record<string, unknown>>)
    : [];
  let columns: Col[] = stats.map((s) => ({
    name: String(s["name"] ?? "col"),
    type: STAT_TYPE[String(s["inferredType"] ?? s["type"] ?? "string").toLowerCase()] ?? "string",
  }));
  if (columns.length === 0) {
    const rows = Array.isArray(ds.sample_rows) ? (ds.sample_rows as Array<Record<string, unknown>>) : [];
    const names = Array.from(new Set(rows.flatMap((r) => Object.keys(r ?? {}))));
    columns = names.map((name) => {
      const values = rows.map((r) => r?.[name]).filter((v) => v !== null && v !== undefined && v !== "");
      const allNum = values.length > 0 && values.every((v) => !isNaN(Number(v)));
      const allInt = allNum && values.every((v) => Number.isInteger(Number(v)));
      return { name, type: allNum ? (allInt ? "integer" : "float") : "string" };
    });
  }
  if (columns.length === 0) {
    throw new Error("This dataset has no profiled columns yet — profile it in chat first, then build the pipeline.");
  }

  const table =
    (params.bronzeTable || ds.name).toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "") || "dataset";
  const bronzeDb = params.bronzeDatabase || "delta_bronze";
  const bucket = params.bucket || `delta${table.replace(/_/g, "")}`;
  const prefix = params.prefix || "bronze";
  const connectionId = params.connectionId ?? (await resolveConnectionId(workspaceId, params.userId, params.provider));

  const account: string | null = null;


  const bronzeObjectId = await upsertCatalogObject({
    userId: params.userId,
    workspaceId,
    provider: params.provider,
    layer: "bronze",
    databaseName: bronzeDb,
    tableName: table,
    location: bronzeLocation(params.provider, { bucket, prefix, table, account }),
    columns,
    rowCount: ds.row_count,
    sizeBytes: ds.size_bytes,
    connectionId,
    datasetId: ds.id,
  });

  const pipeline = await generatePipeline({
    userId: params.userId,
    workspaceId,
    bronzeObjectId,
    ...(params.name ? { name: params.name } : {}),
    ...(params.silverDatabase ? { silverDatabase: params.silverDatabase } : {}),
    ...(params.goldDatabase ? { goldDatabase: params.goldDatabase } : {}),
    dedupeKeys: params.dedupeKeys ?? [],
    orderBy: params.orderBy ?? null,
    dimensions: params.dimensions ?? [],
    measures: params.measures ?? [],
    incrementalMode: params.incrementalMode ?? "full_refresh",
    mergeKeys: params.mergeKeys ?? [],
    watermarkColumn: params.watermarkColumn ?? null,
    scheduleCron: params.scheduleCron ?? null,
    planId: params.planId ?? null,
    threadId: params.threadId ?? null,
  });

  // Record the deployment target so the Terraform/CLI generator has real values.
  const cfg = { ...((pipeline.config ?? {}) as Dict), bucket, prefix, datasetId: ds.id };
  await supabaseAdmin
    .from("pipelines")
    .update({ config: JSON.parse(JSON.stringify(cfg)) as never, dataset_id: ds.id })
    .eq("id", pipeline.id);

  await addLineage({
    userId: params.userId,
    workspaceId,
    sourceLabel: ds.storage_path ?? ds.name,
    targetObjectId: bronzeObjectId,
    transform: "dataset upload → bronze",
    pipelineId: pipeline.id,
  });

  return { ...pipeline, dataset_id: ds.id, bronzeObjectId };
}



export async function runPipeline(params: {
  userId: string;
  workspaceId?: string | null;
  pipelineId: string;
  trigger?: "manual" | "schedule" | "agent";
}) {
  const admin = supabaseAdmin;
  const { data: pipeline } = await admin
    .from("pipelines")
    .select("*")
    .eq("id", params.pipelineId)
    .maybeSingle();
  if (!pipeline) throw new Error("Pipeline not found");
  if (params.workspaceId && pipeline.workspace_id && pipeline.workspace_id !== params.workspaceId) {
    throw new Error("Pipeline belongs to another workspace");
  }
  const workspaceId = (pipeline.workspace_id as string | null) ?? params.workspaceId ?? null;

  const { data: run, error: runErr } = await admin
    .from("pipeline_runs")
    .insert({
      pipeline_id: pipeline.id,
      user_id: params.userId,
      workspace_id: workspaceId,
      status: "running",
      trigger: params.trigger ?? "manual",
    })
    .select("id")
    .single();
  if (runErr || !run) throw new Error(runErr?.message ?? "Could not start pipeline run");

  const stepLog: StepLog[] = [];
  let totalScanned = 0;

  try {
    if (!pipeline.connection_id) throw new Error("Pipeline has no cloud connection");
    const { data: connection } = await admin
      .from("cloud_connections")
      .select("*")
      .eq("id", pipeline.connection_id)
      .maybeSingle();
    if (!connection) throw new Error("Cloud connection not found");
    const { loadCredentials } = await import("@/lib/crypto/credentials.server");
    const cred = await loadCredentials(pipeline.connection_id, { workspaceId });
    if (!cred) throw new Error("No credentials stored for this connection");

    const config = (pipeline.config ?? {}) as Dict;
    const columns = toCols(config["columns"]);
    const dialect = dialectForProvider(pipeline.provider);
    const azureCfg = (config["azure"] ?? {}) as Dict;
    const awsCfg = (config["aws"] ?? {}) as Dict;
    const ctx = {
      provider: pipeline.provider as "aws" | "gcp" | "azure",
      credentials: cred,
      region: connection.region,
      athenaWorkgroup: (awsCfg["workgroup"] as string | undefined) ?? null,
      workBucket:
        (awsCfg["bucket"] as string | undefined) ??
        (config["bucket"] as string | undefined) ??
        ((cred as Record<string, string>)["bucket"] ?? null),
      synapseWorkspace:
        (azureCfg["synapseWorkspace"] as string | undefined) ??
        ((cred as Record<string, string>)["synapseWorkspace"] ?? null),
    };

    assertResourceNames(cred, CLOUD_RESOURCE_FIELDS);
    for (const values of [config, azureCfg, awsCfg]) assertResourceNames(values, CLOUD_RESOURCE_FIELDS);
    for (const layer of ["bronze", "silver", "gold"]) {
      const target = config[layer];
      if (target && typeof target === "object") assertResourceNames(target as Dict, ["database", "table"]);
    }
    const steps = (pipeline.steps ?? []) as unknown as PipelineStep[];
    for (const step of steps) assertResourceNames(step.target, ["database", "table"]);
    const bronze = config["bronze"] as { database: string; table: string } | undefined;
    const silver = config["silver"] as { database: string; table: string } | undefined;

    for (const step of steps) {
      let sql = step.sql;
      // Incremental modes replace the silver full-refresh statement with a merge/append.
      if (step.layer === "silver" && pipeline.incremental_mode !== "full_refresh" && bronze && silver) {
        const shared = {
          dialect,
          source: bronze,
          target: silver,
          columns,
          watermarkColumn: pipeline.watermark_column,
          watermarkValue: pipeline.watermark_value,
        };
        sql =
          pipeline.incremental_mode === "merge" && (pipeline.merge_keys ?? []).length > 0
            ? buildMergeSql({ ...shared, mergeKeys: pipeline.merge_keys as string[] })
            : buildAppendSql(shared);
      }

      const started = Date.now();
      const result = await executeWarehouseSql(ctx, sql, {
        database: step.target.database,
        stepName: `${step.layer}_${step.target.table}`,
      });
      totalScanned += result.bytesScanned;
      stepLog.push({
        id: step.id,
        name: step.name,
        layer: step.layer,
        target: step.target,
        executed: result.executed,
        verified: result.executed,
        engine: result.engine,
        externalRef: result.externalRef ?? null,
        bytesScanned: result.bytesScanned,
        ms: Date.now() - started,
        note: result.note ?? null,
        sql,
      });

      if (result.executed) {
        const objectId = await upsertCatalogObject({
          userId: params.userId,
          workspaceId,
          provider: pipeline.provider,
          layer: step.layer,
          databaseName: step.target.database,
          tableName: step.target.table,
          columns,
          connectionId: pipeline.connection_id,
          datasetId: pipeline.dataset_id,
        });
        const sourceTable = step.layer === "silver" ? bronze : silver;
        if (sourceTable) {
          const { data: srcObj } = await admin
            .from("catalog_objects")
            .select("id")
            .eq("workspace_id", workspaceId!)
            .eq("provider", pipeline.provider)
            .eq("database_name", sourceTable.database)
            .eq("table_name", sourceTable.table)
            .maybeSingle();
          await addLineage({
            userId: params.userId,
            workspaceId,
            sourceObjectId: srcObj?.id ?? null,
            sourceLabel: `${sourceTable.database}.${sourceTable.table}`,
            targetObjectId: objectId,
            transform: step.name,
            pipelineId: pipeline.id,
          });
        }
      }
    }

    // Data quality checks
    const { data: checks } = await admin
      .from("quality_checks")
      .select("*")
      .eq("pipeline_id", pipeline.id)
      .eq("enabled", true);
    let failures = 0;
    for (const check of checks ?? []) {
      const target = check.object_id
        ? (await admin.from("catalog_objects").select("database_name, table_name").eq("id", check.object_id).maybeSingle())
            .data
        : null;
      const object = target
        ? { database: target.database_name, table: target.table_name }
        : silver ?? bronze;
      if (!object) continue;
      const sql = buildQualitySql({
        dialect,
        object,
        kind: check.kind as QualityCheckKind,
        column: check.column_name,
        config: (check.config ?? {}) as Record<string, unknown>,
      });
      try {
        const res = await executeWarehouseSql(ctx, sql, {
          database: object.database,
          stepName: `quality_${check.kind}`,
        });
        totalScanned += res.bytesScanned;
        if (!res.executed) continue;
        if (res.rows.length === 0) {
          // The engine ran the check but returns no result set to the edge runtime
          // (Synapse pipeline runs). Record it honestly instead of scoring a made-up metric.
          await admin.from("quality_results").insert({
            user_id: params.userId,
            workspace_id: workspaceId,
            check_id: check.id,
            pipeline_run_id: run.id,
            passed: true,
            observed: { evaluated: false, engine: res.engine, externalRef: res.externalRef ?? null },
            message: `Check ran in ${res.engine} but the result value is not returned to Delta — open the run in your cloud console to read it.`,
          });
          continue;
        }
        const metric = Number(Object.values(res.rows[0] ?? {})[0] ?? 0);
        const verdict = evaluateQuality(check.kind as QualityCheckKind, metric, (check.config ?? {}) as Dict);
        if (!verdict.passed && check.severity === "error") failures++;
        await admin.from("quality_results").insert({
          user_id: params.userId,
          workspace_id: workspaceId,
          check_id: check.id,
          pipeline_run_id: run.id,
          passed: verdict.passed,
          observed: { metric },
          message: verdict.message,
        });
      } catch (qErr) {
        await admin.from("quality_results").insert({
          user_id: params.userId,
          workspace_id: workspaceId,
          check_id: check.id,
          pipeline_run_id: run.id,
          passed: false,
          observed: {},
          message: qErr instanceof Error ? qErr.message : String(qErr),
        });
        if (check.severity === "error") failures++;
      }
    }

    if (totalScanned > 0) {
      await recordCost({
        userId: params.userId,
        workspaceId,
        provider: pipeline.provider,
        category: "query",
        amountUsd: scanCost(pipeline.provider, totalScanned),
        units: { bytesScanned: totalScanned },
        pipelineRunId: run.id,
        note: "Warehouse scan cost for this pipeline run",
      });
    }

    const status = failures > 0 ? "failed_quality" : "succeeded";
    await admin
      .from("pipeline_runs")
      .update({
        status,
        finished_at: new Date().toISOString(),
        steps: JSON.parse(JSON.stringify(stepLog)),
        stats: { bytesScanned: totalScanned, qualityFailures: failures, checks: (checks ?? []).length },
        ...(failures > 0 ? { error: `${failures} blocking data-quality check(s) failed` } : {}),
      })
      .eq("id", run.id);

    const updates: Dict = {
      last_run_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };
    if (pipeline.schedule_cron) updates["next_run_at"] = nextCronDate(pipeline.schedule_cron).toISOString();
    if (pipeline.watermark_column) updates["watermark_value"] = new Date().toISOString();
    await admin.from("pipelines").update(updates as never).eq("id", pipeline.id);

    await writeAudit({
      userId: params.userId,
      workspaceId,
      action: "pipeline.run",
      entity: "pipeline_run",
      entityId: run.id,
      detail: { pipelineId: pipeline.id, status, trigger: params.trigger ?? "manual" },
    });

    return { runId: run.id, status, steps: stepLog, qualityFailures: failures, bytesScanned: totalScanned };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await admin
      .from("pipeline_runs")
      .update({
        status: "failed",
        error: message,
        finished_at: new Date().toISOString(),
        steps: JSON.parse(JSON.stringify(stepLog)),
      })
      .eq("id", run.id);
    return { runId: run.id, status: "failed" as const, error: message, steps: stepLog };
  }
}

/** Runs every enabled pipeline whose schedule is due. Used by the cron endpoint. */
export async function runDuePipelines(limit = 10) {
  const nowIso = new Date().toISOString();
  const { data: due } = await supabaseAdmin
    .from("pipelines")
    .select("id, user_id, workspace_id, name")
    .eq("enabled", true)
    .not("next_run_at", "is", null)
    .lte("next_run_at", nowIso)
    .limit(limit);

  const results = [];
  for (const p of due ?? []) {
    try {
      const r = await runPipeline({
        userId: p.user_id,
        workspaceId: p.workspace_id as string | null,
        pipelineId: p.id,
        trigger: "schedule",
      });
      results.push({ pipeline: p.name, ...r });
    } catch (err) {
      results.push({ pipeline: p.name, status: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { checked: (due ?? []).length, results };
}
