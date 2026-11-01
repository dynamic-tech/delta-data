/**
 * AWS read-back verification. After a CloudFormation stack reports success Delta
 * asks S3, Glue and Athena whether each object really exists, so nothing is
 * reported as created unless AWS confirms it.
 */
import { s3BucketUrl, signedFetch, type AwsCreds } from "./sigv4.server";

export type VerifiedResource = { kind: string; id: string; status: "created" | "missing" | "no-permission" };

async function glueCall(creds: AwsCreds, op: string, payload: unknown) {
  return signedFetch(creds, "glue", {
    url: `https://glue.${creds.region}.amazonaws.com/`,
    method: "POST",
    body: JSON.stringify(payload),
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": `AWSGlue.${op}` },
  });
}

async function readStatus(response: Response): Promise<VerifiedResource["status"]> {
  if (response.ok) return "created";
  if (response.status === 404) return "missing";
  if (response.status === 403) return "no-permission";
  const text = await response.text();
  let code = "";
  let message = text;
  try {
    const body = JSON.parse(text) as { __type?: string; code?: string; message?: string; Message?: string };
    code = (body.__type ?? body.code ?? "").split("#").pop() ?? "";
    message = body.message ?? body.Message ?? text;
  } catch {
    code = "";
  }
  if (/AccessDenied|Unauthorized/.test(code)) return "no-permission";
  if (code === "EntityNotFoundException" || (code === "InvalidRequestException" && /not found|does not exist/i.test(message))) return "missing";
  throw new Error(`AWS resource read failed (${response.status} ${code}): ${message.slice(0, 500)}`);
}

export async function s3BucketExists(creds: AwsCreds, bucket: string): Promise<VerifiedResource["status"]> {
  const res = await signedFetch(creds, "s3", {
    url: `${s3BucketUrl(bucket, creds.region)}/`,
    method: "HEAD",
  });
  return readStatus(res);
}

export async function glueDatabaseExists(creds: AwsCreds, database: string): Promise<VerifiedResource["status"]> {
  const res = await glueCall(creds, "GetDatabase", { Name: database });
  return readStatus(res);
}

export async function glueTableExists(
  creds: AwsCreds,
  database: string,
  table: string,
): Promise<VerifiedResource["status"]> {
  const res = await glueCall(creds, "GetTable", { DatabaseName: database, Name: table });
  return readStatus(res);
}

export async function athenaWorkgroupExists(creds: AwsCreds, name: string): Promise<VerifiedResource["status"]> {
  const res = await signedFetch(creds, "athena", {
    url: `https://athena.${creds.region}.amazonaws.com/`,
    method: "POST",
    body: JSON.stringify({ WorkGroup: name }),
    headers: { "content-type": "application/x-amz-json-1.1", "x-amz-target": "AmazonAthena.GetWorkGroup" },
  });
  return readStatus(res);
}

/** Verifies every object the stack was meant to create, one AWS call each. */
export async function verifyAwsObjects(
  creds: AwsCreds,
  want: { bucket: string; workgroup: string; databases: string[]; tables: Array<{ database: string; table: string }> },
): Promise<VerifiedResource[]> {
  const out: VerifiedResource[] = [];
  out.push({ kind: "s3-bucket", id: want.bucket, status: await s3BucketExists(creds, want.bucket) });
  out.push({ kind: "athena-workgroup", id: want.workgroup, status: await athenaWorkgroupExists(creds, want.workgroup) });
  for (const db of want.databases) {
    out.push({ kind: "glue-database", id: db, status: await glueDatabaseExists(creds, db) });
  }
  for (const t of want.tables) {
    out.push({
      kind: "glue-table",
      id: `${t.database}.${t.table}`,
      status: await glueTableExists(creds, t.database, t.table),
    });
  }
  return out;
}
