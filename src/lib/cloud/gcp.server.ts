import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "./naming";
import { sanitizeName, type ColumnDef, type LoadInput, type LoadResult } from "./types";
import type { DeploySpec } from "@/lib/deploy/package";
import { gcpTransferBody } from "./pipeline-defs";
import { validateCloudCsv } from "./csv-source";

const enc = new TextEncoder();

function b64url(bytes: Uint8Array | string) {
  const b = typeof bytes === "string" ? enc.encode(bytes) : bytes;
  let s = "";
  for (const byte of b) s += String.fromCharCode(byte);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function pemToPkcs8(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN [^-]+-----/, "")
    .replace(/-----END [^-]+-----/, "")
    .replace(/\s+/g, "");
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function gcpAccessToken(serviceAccount: { client_email: string; private_key: string }, scope: string) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = b64url(
    JSON.stringify({
      iss: serviceAccount.client_email,
      scope,
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const key = await crypto.subtle.importKey(
    "pkcs8",
    pemToPkcs8(serviceAccount.private_key) as unknown as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, enc.encode(`${header}.${claim}`)));
  const jwt = `${header}.${claim}.${b64url(sig)}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
  });
  if (!res.ok) throw new Error(`GCP token exchange failed (${res.status}): ${await res.text()}`);
  const json = (await res.json()) as { access_token: string };
  return json.access_token;
}

function bqType(t: ColumnDef["type"]) {
  switch (t) {
    case "integer":
      return "INT64";
    case "float":
      return "FLOAT64";
    case "boolean":
      return "BOOL";
    case "timestamp":
      return "TIMESTAMP";
    case "date":
      return "DATE";
    default:
      return "STRING";
  }
}

export type BigQueryJob = {
  jobReference?: { projectId?: string; jobId?: string; location?: string };
  status?: { state?: string; errorResult?: { reason?: string; message?: string } };
  statistics?: { load?: { outputRows?: string }; query?: { totalBytesProcessed?: string } };
};

export class BigQueryJobPending extends Error {
  constructor(public readonly reference: { projectId: string; jobId: string; location: string }) {
    super(`BigQuery job ${reference.jobId} is still running in ${reference.location}; completion was not verified. Use Refresh to resume this job before retrying.`);
    this.name = "BigQueryJobPending";
  }
}

export function normalizeGcpLocation(value: string) {
  const location = value.trim().toLowerCase();
  if (!location) throw new Error("Google Cloud requires a dataset location.");
  return location === "us" || location === "eu" ? location.toUpperCase() : location;
}

export async function bigQueryRequest<T>(token: string, path: string, method = "GET", payload?: unknown): Promise<T> {
  return googleApiRequest<T>(token, `https://bigquery.googleapis.com/bigquery/v2/${path}`, method, payload);
}

async function googleApiRequest<T>(token: string, url: string, method = "GET", payload?: unknown): Promise<T> {
  let response: Response | undefined;
  for (let attempt = 0; attempt < 4; attempt++) {
    response = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(payload === undefined ? {} : { "content-type": "application/json" }) },
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
    });
    if (attempt === 3 || !(response.status === 429 || response.status >= 500)) break;
    const seconds = Number(response.headers.get("retry-after"));
    const delay = response.headers.has("retry-after") && Number.isFinite(seconds) ? Math.max(0, seconds * 1000) : 1000 * 2 ** attempt;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  if (!response) throw new Error("BigQuery request was not sent.");
  const body = await response.json() as { error?: { message?: string } };
  if (!response.ok || body.error) throw new Error(`Google Cloud ${method} ${url} failed (${response.status}): ${body.error?.message ?? JSON.stringify(body).slice(0, 500)}`);
  return body as T;
}

export async function ensureGcpSchedule(token: string, spec: DeploySpec, serviceAccount: string) {
  if (!spec.gcpProjectId) throw new Error("A scheduled BigQuery pipeline requires a project ID.");
  const body = gcpTransferBody(spec);
  const parent = `projects/${encodeURIComponent(spec.gcpProjectId)}/locations/${encodeURIComponent(normalizeGcpLocation(spec.region).toLowerCase())}`;
  const base = "https://bigquerydatatransfer.googleapis.com/v1/";
  const matches: Array<{ name: string }> = [];
  let pageToken: string | undefined;
  do {
    const page = await googleApiRequest<{ transferConfigs?: Array<{ name: string; displayName?: string; dataSourceId?: string }>; nextPageToken?: string }>(token, `${base}${parent}/transferConfigs?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`);
    matches.push(...(page.transferConfigs ?? []).filter((config) => config.displayName === body.displayName && config.dataSourceId === "scheduled_query"));
    if (page.nextPageToken && page.nextPageToken === pageToken) throw new Error("BigQuery schedule listing repeated a page token.");
    pageToken = page.nextPageToken;
  } while (pageToken);
  if (matches.length > 1) throw new Error(`More than one managed schedule exists for ${body.displayName}. Remove the duplicate schedules before redeploying.`);
  const account = `serviceAccountName=${encodeURIComponent(serviceAccount)}`;
  const existing = matches[0];
  if (existing && (!/^projects\/[^/]+\/locations\/[^/]+\/transferConfigs\/[^/]+$/.test(existing.name) || existing.name.split("/")[3].toLowerCase() !== normalizeGcpLocation(spec.region).toLowerCase())) throw new Error("The BigQuery schedule response has an unexpected resource name.");
  const result = await googleApiRequest<{ name?: string }>(token, existing ? `${base}${existing.name}?updateMask=display_name,schedule,params,disabled&${account}` : `${base}${parent}/transferConfigs?${account}`, existing ? "PATCH" : "POST", body);
  if (!result.name) throw new Error("BigQuery did not return a scheduled-query resource name.");
  return result.name;
}

export async function submitBigQueryJob(token: string, projectId: string, location: string, configuration: Record<string, unknown>, jobId = `delta_${crypto.randomUUID().replace(/-/g, "")}`) {
  const reference = { projectId, jobId, location };
  try {
    await bigQueryRequest<BigQueryJob>(token, `projects/${encodeURIComponent(projectId)}/jobs`, "POST", { jobReference: reference, configuration });
  } catch (error) {
    if (!(error instanceof Error && error.message.includes("failed (409)"))) throw error;
  }
  return waitForBigQueryJob(token, reference);
}

export async function ensureBigQueryDataset(token: string, projectId: string, dataset: string, location: string) {
  const path = `projects/${encodeURIComponent(projectId)}/datasets`;
  let existing: { location?: string } | undefined;
  try {
    existing = await bigQueryRequest<{ location?: string }>(token, `${path}/${encodeURIComponent(dataset)}`);
  } catch (error) {
    if (!(error instanceof Error && error.message.includes("failed (404)"))) throw error;
    try {
      await bigQueryRequest(token, path, "POST", { datasetReference: { projectId, datasetId: dataset }, location: normalizeGcpLocation(location) });
    } catch (createError) {
      if (!(createError instanceof Error && createError.message.includes("failed (409)"))) throw createError;
    }
    existing = await bigQueryRequest<{ location?: string }>(token, `${path}/${encodeURIComponent(dataset)}`);
  }
  if (normalizeGcpLocation(existing.location ?? "") !== normalizeGcpLocation(location)) throw new Error(`BigQuery dataset ${projectId}.${dataset} is in ${existing.location}, not ${location}. Dataset location cannot be changed.`);
}

export async function waitForBigQueryJob(token: string, reference: { projectId: string; jobId: string; location: string }, timeoutMs = 10 * 60_000): Promise<BigQueryJob> {
  if (!reference.jobId) throw new Error("BigQuery did not return a job ID.");
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const job = await bigQueryRequest<BigQueryJob>(token, `projects/${encodeURIComponent(reference.projectId)}/jobs/${encodeURIComponent(reference.jobId)}?location=${encodeURIComponent(reference.location)}`);
    if (job.status?.errorResult) throw new Error(`BigQuery job ${reference.jobId} failed: ${job.status.errorResult.message ?? job.status.errorResult.reason}`);
    if (job.status?.state === "DONE") return { ...job, jobReference: { ...reference, ...job.jobReference } };
    await new Promise((resolve) => setTimeout(resolve, Math.min(2000, Math.max(0, deadline - Date.now()))));
  }
  throw new BigQueryJobPending(reference);
}

export async function runGcpLoad(input: LoadInput): Promise<LoadResult> {
  assertResourceNames(input.credentials, CLOUD_RESOURCE_FIELDS);
  assertResourceNames(input.target, CLOUD_RESOURCE_FIELDS);
  validateCloudCsv(input, true);
  const c = input.credentials as Record<string, unknown>;
  const sa = (typeof c.serviceAccountJson === "string"
    ? JSON.parse(c.serviceAccountJson as string)
    : c.serviceAccountJson) as { client_email: string; private_key: string; project_id?: string } | undefined;
  if (!sa?.client_email || !sa?.private_key) throw new Error("GCP connection is missing a service account JSON key");
  const projectId = (c.projectId as string) || sa.project_id;
  if (!projectId) throw new Error("GCP connection is missing a project id");

  const region = normalizeGcpLocation(input.target.region || (c.region as string) || "US");
  const bucket = (input.target.bucket || (c.bucket as string) || "").trim();
  if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(bucket)) throw new Error("A valid Google Cloud Storage bucket name is required. Saved bucket names are never silently changed.");
  const prefix = (input.target.prefix || "bronze").replace(/^\/+|\/+$/g, "");
  const dataset = sanitizeName(input.target.database || "delta_bronze");
  const table = sanitizeName(input.target.table || "dataset");

  const token = await gcpAccessToken(sa, "https://www.googleapis.com/auth/cloud-platform");
  const auth = { authorization: `Bearer ${token}` };

  await input.log("gcs:bucket", `Ensuring GCS bucket gs://${bucket}`);
  const bucketRes = await fetch(`https://storage.googleapis.com/storage/v1/b/${bucket}`, { headers: auth });
  if (bucketRes.status === 404) {
    const created = await fetch(`https://storage.googleapis.com/storage/v1/b?project=${projectId}`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ name: bucket, location: region, storageClass: "STANDARD", iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: "enforced" } }),
    });
    if (!created.ok) throw new Error(`GCS bucket create failed (${created.status}): ${await created.text()}`);
    await input.log("gcs:bucket", `Created gs://${bucket}`);
  } else if (!bucketRes.ok) {
    throw new Error(`GCS bucket check failed (${bucketRes.status}): ${await bucketRes.text()}`);
  } else {
    const existing = await bucketRes.json() as { location?: string };
    if (existing.location?.toLowerCase() !== region.toLowerCase()) throw new Error(`GCS bucket ${bucket} is in ${existing.location}, not ${region}. Use a colocated bucket for this load.`);
  }

  const objectName = `${prefix}/${table}/${input.file.name}`;
  await input.log("gcs:upload", `Uploading ${input.file.bytes.byteLength} bytes to gs://${bucket}/${objectName}`);
  const up = await fetch(
    `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(objectName)}`,
    { method: "POST", headers: { ...auth, "content-type": input.file.contentType }, body: input.file.bytes as BodyInit },
  );
  if (!up.ok) throw new Error(`GCS upload failed (${up.status}): ${await up.text()}`);

  await input.log("bq:dataset", `Ensuring BigQuery dataset ${projectId}.${dataset}`);
  await ensureBigQueryDataset(token, projectId, dataset, region);

  await input.log("bq:load", `Starting BigQuery load job into ${dataset}.${table}`);
  const completed = await submitBigQueryJob(token, projectId, region, {
        load: {
          sourceUris: [`gs://${bucket}/${objectName}`],
          destinationTable: { projectId, datasetId: dataset, tableId: table },
          sourceFormat: "CSV",
          skipLeadingRows: 1,
          writeDisposition: "WRITE_TRUNCATE",
          allowQuotedNewlines: true,
          schema: { fields: input.columns.map((col) => ({ name: col.name, type: bqType(col.type), mode: "NULLABLE" })) },
        },
  }, input.idempotencyKey ? `delta_${input.idempotencyKey.replace(/-/g, "")}_load` : undefined);
  await input.log("bq:load", `Load complete — ${completed.statistics?.load?.outputRows ?? "?"} rows`);

  const ddl = `CREATE TABLE IF NOT EXISTS \`${projectId}.${dataset}.${table}\` (\n${input.columns
    .map((col) => `  ${col.name} ${bqType(col.type)}`)
    .join(",\n")}\n);`;

  await input.log("done", `Loaded into BigQuery ${projectId}.${dataset}.${table}`);
  return {
    location: `gs://${bucket}/${objectName}`,
    warehouse: `bigquery:${projectId}.${dataset}.${table}`,
    ddl,
    notes: ["Raw CSV retained in GCS as the bronze layer; BigQuery table is the silver landing copy."],
  };
}
