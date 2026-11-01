import { signedFetch, type AwsCreds } from "./sigv4.server";
import { bigQueryRequest, gcpAccessToken, submitBigQueryJob } from "./gcp.server";
import {
  azureAccessToken,
  ensureScriptPipeline,
  ensureServerlessLinkedService,
  runPipelineAndWait,
  synapseAuthFrom,
} from "./synapse.server";
import type { Provider } from "./types";
import { athenaSqlForStep } from "@/lib/pipelines/sql";

export type QueryResult = {
  executed: boolean;
  rows: Array<Record<string, string | null>>;
  bytesScanned: number;
  engine: string;
  note?: string;
  /** Provider-side identifier for the execution (Synapse pipeline run id, Athena query id). */
  externalRef?: string | null;
};

export type QueryContext = {
  provider: Provider;
  credentials: Record<string, unknown>;
  region?: string | null;
  /** S3 bucket used for Athena query results (AWS only) */
  workBucket?: string | null;
  athenaWorkgroup?: string | null;
  /** Synapse workspace provisioned for this pipeline (Azure only) */
  synapseWorkspace?: string | null;
};

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function runBigQuery(ctx: QueryContext, sql: string): Promise<QueryResult> {
  const c = ctx.credentials;
  const sa = (typeof c["serviceAccountJson"] === "string"
    ? JSON.parse(c["serviceAccountJson"] as string)
    : c["serviceAccountJson"]) as { client_email: string; private_key: string; project_id?: string } | undefined;
  if (!sa?.client_email || !sa?.private_key) throw new Error("GCP connection is missing a service account JSON key");
  const projectId = (c["projectId"] as string) || sa.project_id;
  if (!projectId) throw new Error("GCP connection is missing a project id");

  const token = await gcpAccessToken(sa, "https://www.googleapis.com/auth/cloud-platform");
  const location = ctx.region || String(c["region"] ?? "US");
  const job = await submitBigQueryJob(token, projectId, location, { query: { query: sql, useLegacySql: false } });
  const jobId = job.jobReference?.jobId;
  if (!jobId) throw new Error("BigQuery completed without returning its job ID.");
  const json = await bigQueryRequest<{
    schema?: { fields?: Array<{ name: string }> };
    rows?: Array<{ f: Array<{ v: string | null }> }>;
    totalBytesProcessed?: string;
  }>(token, `projects/${encodeURIComponent(projectId)}/queries/${encodeURIComponent(jobId)}?location=${encodeURIComponent(job.jobReference?.location ?? location)}&maxResults=100`);
  const fields = json.schema?.fields ?? [];
  const rows = (json.rows ?? []).map((r) =>
    Object.fromEntries(r.f.map((cell, i) => [fields[i]?.name ?? `c${i}`, cell.v])),
  );
  return { executed: true, rows, bytesScanned: Number(json.totalBytesProcessed ?? job.statistics?.query?.totalBytesProcessed ?? 0), engine: "bigquery", externalRef: jobId };
}

async function athenaCall(creds: AwsCreds, target: string, payload: unknown) {
  const res = await signedFetch(creds, "athena", {
    url: `https://athena.${creds.region}.amazonaws.com/`,
    method: "POST",
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AmazonAthena.${target}` },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Athena ${target} failed (${res.status}): ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : {};
}

async function runAthena(ctx: QueryContext, sql: string, database?: string): Promise<QueryResult> {
  const c = ctx.credentials as Record<string, string>;
  if (!c["accessKeyId"] || !c["secretAccessKey"]) throw new Error("AWS connection is missing access keys");
  const region = ctx.region || c["region"] || "us-east-1";
  const creds: AwsCreds = {
    accessKeyId: c["accessKeyId"],
    secretAccessKey: c["secretAccessKey"],
    sessionToken: c["sessionToken"],
    region,
  };
  const bucket = ctx.workBucket || c["bucket"];
  if (!bucket) throw new Error("An S3 bucket is required for Athena query results");

  const start = (await athenaCall(creds, "StartQueryExecution", {
    QueryString: athenaSqlForStep(sql),
    ClientRequestToken: crypto.randomUUID(),
    WorkGroup: ctx.athenaWorkgroup || c["athenaWorkgroup"] || "primary",
    ResultConfiguration: { OutputLocation: `s3://${bucket}/athena-results/` },
    ...(database ? { QueryExecutionContext: { Database: database } } : {}),
  })) as { QueryExecutionId: string };

  let state = "QUEUED";
  let bytes = 0;
  let reason = "";
  let statementType = "";
  for (let i = 0; i < 60 && (state === "QUEUED" || state === "RUNNING"); i++) {
    await sleep(2000);
    const info = (await athenaCall(creds, "GetQueryExecution", {
      QueryExecutionId: start.QueryExecutionId,
    })) as { QueryExecution: { StatementType?: string; Status: { State: string; StateChangeReason?: string }; Statistics?: { DataScannedInBytes?: number } } };
    state = info.QueryExecution.Status.State;
    reason = info.QueryExecution.Status.StateChangeReason ?? "";
    bytes = info.QueryExecution.Statistics?.DataScannedInBytes ?? bytes;
    statementType = info.QueryExecution.StatementType ?? statementType;
  }
  if (state !== "SUCCEEDED") {
    if (state === "QUEUED" || state === "RUNNING") await athenaCall(creds, "StopQueryExecution", { QueryExecutionId: start.QueryExecutionId });
    throw new Error(`Athena query ${start.QueryExecutionId} ${state}: ${reason || "completion was not verified"}`);
  }
  if (statementType === "DDL") return { executed: true, rows: [], bytesScanned: bytes, engine: "athena", externalRef: start.QueryExecutionId };

  const results = (await athenaCall(creds, "GetQueryResults", {
    QueryExecutionId: start.QueryExecutionId,
    MaxResults: 100,
  })) as {
    ResultSet: {
      Rows: Array<{ Data: Array<{ VarCharValue?: string }> }>;
      ResultSetMetadata: { ColumnInfo: Array<{ Name: string }> };
    };
  };
  const cols = (results.ResultSet?.ResultSetMetadata?.ColumnInfo ?? []).map((c2) => c2.Name);
  const rows = (results.ResultSet?.Rows ?? []).slice(1).map((r) =>
    Object.fromEntries(cols.map((name, i) => [name, r.Data[i]?.VarCharValue ?? null])),
  );
  return {
    executed: true,
    rows,
    bytesScanned: bytes,
    engine: "athena",
    externalRef: start.QueryExecutionId,
    note: `Executed by Athena query ${start.QueryExecutionId} (${bytes} bytes scanned).`,
  };
}

function sanitizeActivity(name: string) {
  return name.replace(/[^A-Za-z0-9_ ]+/g, " ").trim().slice(0, 55) || "delta_step";
}

/**
 * Azure: the SQL is executed by a Synapse pipeline in the user's workspace.
 * Delta creates/updates the pipeline, starts a run, and reports what Azure says.
 */
async function runSynapse(ctx: QueryContext, sql: string, stepName?: string): Promise<QueryResult> {
  const auth = synapseAuthFrom(ctx.credentials);
  if (!auth) {
    throw new Error(
      "Azure needs an app registration (tenant id, client id, client secret) before Delta can run SQL in Synapse. Add it on the Cloud connections page.",
    );
  }
  const workspace = ctx.synapseWorkspace || String(ctx.credentials["synapseWorkspace"] ?? "");
  if (!workspace) {
    throw new Error(
      "No Synapse workspace has been provisioned for this pipeline yet. Deploy the pipeline to Azure first — Delta will not report transformations it has not run.",
    );
  }
  const target = { ...auth, workspace };
  const token = await azureAccessToken(auth, "dev");
  await ensureServerlessLinkedService(target, token);
  const activity = sanitizeActivity(stepName ?? "delta_step");
  const pipelineName = `delta_${activity.replace(/\s+/g, "_").toLowerCase()}`.slice(0, 60);
  await ensureScriptPipeline(target, token, pipelineName, [{ name: activity, sql }]);
  const run = await runPipelineAndWait(target, token, pipelineName);

  if (run.status !== "Succeeded") {
    throw new Error(
      `Synapse pipeline run ${run.runId} finished as ${run.status}${run.message ? `: ${run.message}` : ""}.`,
    );
  }
  return {
    executed: true,
    rows: [],
    bytesScanned: 0,
    engine: "synapse-pipeline",
    externalRef: run.runId,
    note: `Executed by Synapse pipeline ${pipelineName} (run ${run.runId}) in ${Math.round(run.durationMs / 1000)}s.`,
  };
}

/** Executes SQL against the connected warehouse: BigQuery, Athena, or a Synapse pipeline. */
export async function executeWarehouseSql(
  ctx: QueryContext,
  sql: string,
  opts?: { database?: string; stepName?: string },
): Promise<QueryResult> {
  if (ctx.provider === "gcp") return runBigQuery(ctx, sql);
  if (ctx.provider === "aws") return runAthena(ctx, sql, opts?.database);
  return runSynapse(ctx, sql, opts?.stepName);
}
