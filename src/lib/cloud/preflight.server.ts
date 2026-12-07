import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "./naming";
import { signedFetch, type AwsCreds } from "./sigv4.server";
import { gcpAccessToken } from "./gcp.server";
import { azureBlobFetch, prepareAzureStorageCredentials } from "./azure.server";
import { sanitizeBucket, type LoadTarget, type Provider } from "./types";

export type PreflightStep = { step: string; ok: boolean; message: string };
export type PreflightResult = {
  provider: Provider;
  ok: boolean;
  steps: PreflightStep[];
  probeObject: string | null;
  cleanedUp: boolean;
};

const enc = new TextEncoder();

function probeName(prefix?: string) {
  const base = (prefix || "bronze").replace(/^\/+|\/+$/g, "");
  return `${base}/_delta_preflight/probe-${Date.now()}.txt`;
}

const PROBE_BODY = enc.encode("delta preflight probe\n");

async function body(res: Response) {
  try {
    return (await res.text()).slice(0, 300);
  } catch {
    return "";
  }
}

async function awsPreflight(creds: Record<string, string>, target: LoadTarget, steps: PreflightStep[]) {
  if (!creds.accessKeyId || !creds.secretAccessKey) throw new Error("Missing accessKeyId / secretAccessKey");
  const region = target.region || creds.region || "us-east-1";
  const c: AwsCreds = {
    accessKeyId: creds.accessKeyId,
    secretAccessKey: creds.secretAccessKey,
    sessionToken: creds.sessionToken,
    region,
  };

  const sts = await signedFetch(c, "sts", {
    url: `https://sts.${region}.amazonaws.com/?Action=GetCallerIdentity&Version=2011-06-15`,
    method: "GET",
  });
  if (!sts.ok) throw new Error(`Credentials rejected by STS (${sts.status}): ${await body(sts)}`);
  steps.push({ step: "credentials", ok: true, message: `AWS credentials valid in ${region}` });

  const bucket = sanitizeBucket(target.bucket || creds.bucket || "");
  const base = `https://${bucket}.s3.${region}.amazonaws.com`;
  const head = await signedFetch(c, "s3", { url: `${base}/`, method: "HEAD" });
  if (head.status === 404) {
    const conf =
      region === "us-east-1"
        ? undefined
        : `<CreateBucketConfiguration xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><LocationConstraint>${region}</LocationConstraint></CreateBucketConfiguration>`;
    const created = await signedFetch(c, "s3", { url: `${base}/`, method: "PUT", body: conf });
    if (!created.ok) throw new Error(`Cannot create bucket ${bucket} (${created.status}): ${await body(created)}`);
    steps.push({ step: "bucket", ok: true, message: `Created s3://${bucket}` });
  } else if (!head.ok) {
    throw new Error(`Bucket ${bucket} not accessible (${head.status})`);
  } else {
    steps.push({ step: "bucket", ok: true, message: `s3://${bucket} reachable` });
  }

  const key = probeName(target.prefix);
  const put = await signedFetch(c, "s3", {
    url: `${base}/${key}`,
    method: "PUT",
    body: PROBE_BODY,
    headers: { "content-type": "text/plain" },
  });
  if (!put.ok) throw new Error(`Write permission check failed (${put.status}): ${await body(put)}`);
  steps.push({ step: "write", ok: true, message: `Wrote temporary object s3://${bucket}/${key}` });

  const get = await signedFetch(c, "s3", { url: `${base}/${key}`, method: "GET" });
  if (!get.ok) throw new Error(`Read-back of the temporary object failed (${get.status})`);
  steps.push({ step: "read", ok: true, message: "Read the temporary object back" });

  const del = await signedFetch(c, "s3", { url: `${base}/${key}`, method: "DELETE" });
  const cleaned = del.ok || del.status === 204;
  steps.push({
    step: "cleanup",
    ok: cleaned,
    message: cleaned ? "Deleted the temporary object" : `Could not delete probe object (${del.status})`,
  });
  return { probeObject: `s3://${bucket}/${key}`, cleanedUp: cleaned };
}

async function gcpPreflight(creds: Record<string, unknown>, target: LoadTarget, steps: PreflightStep[]) {
  const sa = (typeof creds.serviceAccountJson === "string"
    ? JSON.parse(creds.serviceAccountJson as string)
    : creds.serviceAccountJson) as { client_email: string; private_key: string; project_id?: string } | undefined;
  if (!sa?.client_email || !sa?.private_key) throw new Error("Missing service account JSON key");
  const projectId = (creds.projectId as string) || sa.project_id;
  if (!projectId) throw new Error("Missing project id");

  const token = await gcpAccessToken(sa, "https://www.googleapis.com/auth/cloud-platform");
  const auth = { authorization: `Bearer ${token}` };
  steps.push({ step: "credentials", ok: true, message: `Service account ${sa.client_email} authenticated` });

  const region = target.region || (creds.region as string) || "us";
  const bucket = sanitizeBucket(target.bucket || (creds.bucket as string) || "");
  const bRes = await fetch(`https://storage.googleapis.com/storage/v1/b/${bucket}`, { headers: auth });
  if (bRes.status === 404) {
    const created = await fetch(`https://storage.googleapis.com/storage/v1/b?project=${projectId}`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ name: bucket, location: region.toUpperCase(), storageClass: "STANDARD" }),
    });
    if (!created.ok) throw new Error(`Cannot create bucket ${bucket} (${created.status}): ${await body(created)}`);
    steps.push({ step: "bucket", ok: true, message: `Created gs://${bucket}` });
  } else if (!bRes.ok) {
    throw new Error(`Bucket ${bucket} not accessible (${bRes.status}): ${await body(bRes)}`);
  } else {
    steps.push({ step: "bucket", ok: true, message: `gs://${bucket} reachable` });
  }

  const name = probeName(target.prefix);
  const up = await fetch(
    `https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(name)}`,
    { method: "POST", headers: { ...auth, "content-type": "text/plain" }, body: PROBE_BODY as BodyInit },
  );
  if (!up.ok) throw new Error(`Write permission check failed (${up.status}): ${await body(up)}`);
  steps.push({ step: "write", ok: true, message: `Wrote temporary object gs://${bucket}/${name}` });

  const get = await fetch(
    `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(name)}?alt=media`,
    { headers: auth },
  );
  if (!get.ok) throw new Error(`Read-back of the temporary object failed (${get.status})`);
  steps.push({ step: "read", ok: true, message: "Read the temporary object back" });

  const bq = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/datasets?maxResults=1`, {
    headers: auth,
  });
  steps.push({
    step: "warehouse",
    ok: bq.ok,
    message: bq.ok ? "BigQuery API reachable" : `BigQuery API check failed (${bq.status})`,
  });
  if (!bq.ok) throw new Error(`BigQuery API not reachable (${bq.status}): ${await body(bq)}`);

  const del = await fetch(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(name)}`, {
    method: "DELETE",
    headers: auth,
  });
  const cleaned = del.ok || del.status === 204;
  steps.push({
    step: "cleanup",
    ok: cleaned,
    message: cleaned ? "Deleted the temporary object" : `Could not delete probe object (${del.status})`,
  });
  return { probeObject: `gs://${bucket}/${name}`, cleanedUp: cleaned };
}

async function azurePreflight(creds: Record<string, string>, target: LoadTarget, steps: PreflightStep[]) {
  Object.assign(creds, await prepareAzureStorageCredentials(creds, target));
  const account = creds.storageAccount;
  const accountKey = creds.storageAccountKey;
  if (!account || !accountKey) throw new Error("Missing storageAccount / storageAccountKey");
  const container = sanitizeBucket(target.bucket || creds.container || "");
  const base = `https://${account}.blob.core.windows.net`;

  const created = await azureBlobFetch(account, accountKey, "PUT", `${base}/${container}?restype=container`);
  if (!created.ok && !(created.status === 409 && created.headers.get("x-ms-error-code") === "ContainerAlreadyExists")) {
    throw new Error(`Container check failed (${created.status}): ${await body(created)}`);
  }
  steps.push({ step: "credentials", ok: true, message: `Storage account ${account} accepted the signed request` });
  steps.push({
    step: "bucket",
    ok: true,
    message: created.status === 409 ? `Container ${container} already exists` : `Created container ${container}`,
  });

  const path = probeName(target.prefix);
  const put = await azureBlobFetch(account, accountKey, "PUT", `${base}/${container}/${path}`, PROBE_BODY, {
    "x-ms-blob-type": "BlockBlob",
    "content-type": "text/plain",
  });
  if (!put.ok) throw new Error(`Write permission check failed (${put.status}): ${await body(put)}`);
  steps.push({ step: "write", ok: true, message: `Wrote temporary blob ${container}/${path}` });

  const get = await azureBlobFetch(account, accountKey, "GET", `${base}/${container}/${path}`);
  if (!get.ok) throw new Error(`Read-back of the temporary blob failed (${get.status})`);
  steps.push({ step: "read", ok: true, message: "Read the temporary blob back" });

  const del = await azureBlobFetch(account, accountKey, "DELETE", `${base}/${container}/${path}`);
  const cleaned = del.ok || del.status === 202;
  steps.push({
    step: "cleanup",
    ok: cleaned,
    message: cleaned ? "Deleted the temporary blob" : `Could not delete probe blob (${del.status})`,
  });
  return { probeObject: `${container}/${path}`, cleanedUp: cleaned };
}

/**
 * Verifies credentials by performing a minimal signed round-trip against the
 * provider: authenticate, ensure the target container/bucket, write a tiny
 * temporary object, read it back, then delete it. Throws on the first failure
 * with the partial step list attached.
 */
export async function preflightConnection(params: {
  provider: Provider;
  credentials: Record<string, unknown>;
  target?: LoadTarget;
}): Promise<PreflightResult> {
  const steps: PreflightStep[] = [];
  const target = params.target ?? {};
  try {
    assertResourceNames(params.credentials, CLOUD_RESOURCE_FIELDS);
    assertResourceNames(target, CLOUD_RESOURCE_FIELDS);
    let out: { probeObject: string; cleanedUp: boolean };
    if (params.provider === "aws") out = await awsPreflight(params.credentials as Record<string, string>, target, steps);
    else if (params.provider === "gcp") out = await gcpPreflight(params.credentials, target, steps);
    else if (params.provider === "azure")
      out = await azurePreflight(params.credentials as Record<string, string>, target, steps);
    else throw new Error(`Unsupported provider ${params.provider}`);
    return { provider: params.provider, ok: true, steps, ...out };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    steps.push({ step: "failed", ok: false, message });
    const failure = new Error(message) as Error & { steps?: PreflightStep[] };
    failure.steps = steps;
    throw failure;
  }
}
