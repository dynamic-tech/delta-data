import { sanitizeBucket, sanitizeName, type ColumnDef, type LoadInput, type LoadResult } from "./types";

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
    default:
      return "STRING";
  }
}

export async function runGcpLoad(input: LoadInput): Promise<LoadResult> {
  const c = input.credentials as Record<string, unknown>;
  const sa = (typeof c.serviceAccountJson === "string"
    ? JSON.parse(c.serviceAccountJson as string)
    : c.serviceAccountJson) as { client_email: string; private_key: string; project_id?: string } | undefined;
  if (!sa?.client_email || !sa?.private_key) throw new Error("GCP connection is missing a service account JSON key");
  const projectId = (c.projectId as string) || sa.project_id;
  if (!projectId) throw new Error("GCP connection is missing a project id");

  const region = input.target.region || (c.region as string) || "us";
  const bucket = sanitizeBucket(input.target.bucket || (c.bucket as string) || "");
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
      body: JSON.stringify({ name: bucket, location: region.toUpperCase(), storageClass: "STANDARD" }),
    });
    if (!created.ok) throw new Error(`GCS bucket create failed (${created.status}): ${await created.text()}`);
    await input.log("gcs:bucket", `Created gs://${bucket}`);
  } else if (!bucketRes.ok) {
    throw new Error(`GCS bucket check failed (${bucketRes.status}): ${await bucketRes.text()}`);
  }

  const objectName = `${prefix}/${table}/${input.file.name}`;
  await input.log("gcs:upload", `Uploading ${input.file.bytes.byteLength} bytes to gs://${bucket}/${objectName}`);
  const up = await fetch(
    `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(objectName)}`,
    { method: "POST", headers: { ...auth, "content-type": input.file.contentType }, body: input.file.bytes as BodyInit },
  );
  if (!up.ok) throw new Error(`GCS upload failed (${up.status}): ${await up.text()}`);

  await input.log("bq:dataset", `Ensuring BigQuery dataset ${projectId}.${dataset}`);
  const dsRes = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/datasets/${dataset}`, {
    headers: auth,
  });
  if (dsRes.status === 404) {
    const created = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/datasets`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({
        datasetReference: { projectId, datasetId: dataset },
        location: region.toUpperCase(),
      }),
    });
    if (!created.ok) throw new Error(`BigQuery dataset create failed (${created.status}): ${await created.text()}`);
  }

  await input.log("bq:load", `Starting BigQuery load job into ${dataset}.${table}`);
  const jobRes = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/jobs`, {
    method: "POST",
    headers: { ...auth, "content-type": "application/json" },
    body: JSON.stringify({
      configuration: {
        load: {
          sourceUris: [`gs://${bucket}/${objectName}`],
          destinationTable: { projectId, datasetId: dataset, tableId: table },
          sourceFormat: "CSV",
          skipLeadingRows: 1,
          writeDisposition: "WRITE_TRUNCATE",
          allowQuotedNewlines: true,
          schema: { fields: input.columns.map((col) => ({ name: col.name, type: bqType(col.type), mode: "NULLABLE" })) },
        },
      },
      jobReference: { projectId, location: region.toUpperCase() },
    }),
  });
  if (!jobRes.ok) throw new Error(`BigQuery load job failed (${jobRes.status}): ${await jobRes.text()}`);
  const job = (await jobRes.json()) as { jobReference: { jobId: string; location?: string } };

  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    const statusRes = await fetch(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/jobs/${job.jobReference.jobId}?location=${encodeURIComponent(job.jobReference.location ?? region.toUpperCase())}`,
      { headers: auth },
    );
    const status = (await statusRes.json()) as {
      status?: { state?: string; errorResult?: { message?: string } };
      statistics?: { load?: { outputRows?: string } };
    };
    if (status.status?.errorResult) throw new Error(`BigQuery load failed: ${status.status.errorResult.message}`);
    if (status.status?.state === "DONE") {
      await input.log("bq:load", `Load complete — ${status.statistics?.load?.outputRows ?? "?"} rows`);
      break;
    }
    if (i === 39) await input.log("bq:load", "Load job still running; check BigQuery console", { level: "warn" });
  }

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
