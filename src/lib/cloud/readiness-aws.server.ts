/**
 * AWS readiness checks. Each item is answered by calling AWS with the stored
 * keys, so Present means Delta really saw it and No permission means the keys
 * are not allowed to look.
 */
import { signedFetch, type AwsCreds } from "./sigv4.server";
import type { ReadinessItem, ReadinessReport, ReadinessStatus } from "./readiness.server";

type Cred = Record<string, string>;

function statusFor(status: number): ReadinessStatus {
  if (status === 401) return "sign-in-rejected";
  if (status === 403) return "no-permission";
  if (status === 404) return "missing";
  return "unknown";
}

async function probe(
  creds: AwsCreds,
  service: string,
  init: { url: string; method: string; body?: string; headers?: Record<string, string> },
): Promise<{ ok: boolean; status: number; text: string }> {
  try {
    const res = await signedFetch(creds, service, init);
    let text = "";
    try {
      text = await res.text();
    } catch {
      text = "";
    }
    return { ok: res.ok, status: res.status, text };
  } catch (err) {
    return { ok: false, status: 0, text: err instanceof Error ? err.message : String(err) };
  }
}

const jsonHeaders = (target: string) => ({
  "content-type": "application/x-amz-json-1.1",
  "x-amz-target": target,
});

/** Runs every AWS prerequisite check for one cloud connection's credentials. */
export async function checkAwsReadiness(params: {
  connectionId: string;
  credentials: Record<string, unknown>;
}): Promise<ReadinessReport> {
  const cred = params.credentials as Cred;
  const items: ReadinessItem[] = [];
  const push = (i: ReadinessItem) => items.push(i);

  const accessKeyId = cred["accessKeyId"] ?? "";
  const secretAccessKey = cred["secretAccessKey"] ?? "";
  const region = cred["region"] || "us-east-1";
  const hasKeys = !!(accessKeyId && secretAccessKey);

  push({
    key: "access-keys",
    title: "Access key ID and secret access key",
    why: "Delta signs every AWS request with this key pair to create and run your data platform.",
    status: hasKeys ? "present" : "missing",
    detail: hasKeys
      ? `Key ${accessKeyId.slice(0, 4)}…${accessKeyId.slice(-4)} in ${region}.`
      : "No access keys saved on this AWS account.",
    fix: "aws iam create-access-key --user-name delta-deployer",
    canAutoCreate: false,
  });

  if (!hasKeys) {
    return {
      provider: "aws",
      connectionId: params.connectionId,
      checkedAt: new Date().toISOString(),
      ready: false,
      items: [
        ...items,
        {
          key: "live-check",
          title: "Live check against AWS",
          why: "Delta reads each object back from AWS so it never reports something that does not exist.",
          status: "missing",
          detail: "Save the access keys on the Cloud connections page, then run the check again.",
          canAutoCreate: false,
        },
      ],
    };
  }

  const creds: AwsCreds = {
    accessKeyId,
    secretAccessKey,
    ...(cred["sessionToken"] ? { sessionToken: cred["sessionToken"] } : {}),
    region,
  };

  // Who am I?
  const sts = await probe(creds, "sts", {
    url: `https://sts.${region}.amazonaws.com/`,
    method: "POST",
    body: new URLSearchParams({ Action: "GetCallerIdentity", Version: "2011-06-15" }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
  });
  const account = sts.text.match(/<Account>([^<]+)<\/Account>/)?.[1] ?? null;
  const arn = sts.text.match(/<Arn>([^<]+)<\/Arn>/)?.[1] ?? null;
  push({
    key: "identity",
    title: "AWS account and identity",
    why: "Everything Delta creates is billed to and lives inside this account.",
    status: sts.ok ? "present" : statusFor(sts.status),
    detail: sts.ok ? `Account ${account ?? "unknown"} as ${arn ?? "unknown identity"}.` : `AWS said ${sts.status || "no response"}.`,
    fix: "aws sts get-caller-identity",
    canAutoCreate: false,
  });

  // Region
  push({
    key: "region",
    title: `Default region ${region}`,
    why: "The bucket, Glue catalog and Athena workgroup are all created in this region.",
    status: cred["region"] ? "present" : "unknown",
    detail: cred["region"] ? `Using ${region}.` : `No region saved — Delta falls back to ${region}.`,
    canAutoCreate: false,
  });

  // S3: can we list buckets (create permission proxy)?
  const s3 = await probe(creds, "s3", { url: `https://s3.${region}.amazonaws.com/`, method: "GET" });
  push({
    key: "s3-permission",
    title: "Permission to create and write S3 buckets",
    why: "The bronze, silver and gold data all lands in an S3 bucket Delta creates.",
    status: s3.ok ? "present" : statusFor(s3.status),
    detail: s3.ok ? "S3 accepted a bucket listing with these keys." : `S3 said ${s3.status || "no response"}.`,
    fix: "Attach AmazonS3FullAccess (or a scoped policy allowing s3:CreateBucket, s3:PutObject) to the Delta user.",
    canAutoCreate: false,
  });

  // The saved bucket, if any
  const bucket = cred["bucket"] ?? "";
  if (bucket) {
    const head = await probe(creds, "s3", {
      url: `https://${bucket}.s3.${region}.amazonaws.com/`,
      method: "HEAD",
    });
    push({
      key: "s3-bucket",
      title: `S3 bucket ${bucket}`,
      why: "Bronze, silver and gold prefixes live inside this bucket.",
      status: head.ok ? "present" : statusFor(head.status),
      detail: head.ok ? "Bucket found and reachable." : `AWS said ${head.status} — Delta can create it during a deployment.`,
      canAutoCreate: true,
    });
  } else {
    push({
      key: "s3-bucket",
      title: "S3 bucket",
      why: "Bronze, silver and gold prefixes live inside this bucket.",
      status: "missing",
      detail: "Delta will pick a globally unique name and create it on the next deployment.",
      canAutoCreate: true,
    });
  }

  // Glue catalog
  const glue = await probe(creds, "glue", {
    url: `https://glue.${region}.amazonaws.com/`,
    method: "POST",
    body: JSON.stringify({ MaxResults: 1 }),
    headers: jsonHeaders("AWSGlue.GetDatabases"),
  });
  push({
    key: "glue-permission",
    title: "Glue Data Catalog access",
    why: "Each medallion layer is registered as a Glue database and table so Athena can query it.",
    status: glue.ok ? "present" : statusFor(glue.status),
    detail: glue.ok ? "Glue accepted a catalog read with these keys." : `Glue said ${glue.status || "no response"}.`,
    fix: "Attach AWSGlueConsoleFullAccess (or glue:*Database, glue:*Table permissions) to the Delta user.",
    canAutoCreate: false,
  });

  // Athena
  const athena = await probe(creds, "athena", {
    url: `https://athena.${region}.amazonaws.com/`,
    method: "POST",
    body: JSON.stringify({ MaxResults: 1 }),
    headers: jsonHeaders("AmazonAthena.ListWorkGroups"),
  });
  push({
    key: "athena-permission",
    title: "Athena can run the silver and gold SQL",
    why: "Delta builds silver and gold by running real Athena queries — not by describing them.",
    status: athena.ok ? "present" : statusFor(athena.status),
    detail: athena.ok ? "Athena accepted a workgroup listing." : `Athena said ${athena.status || "no response"}.`,
    fix: "Attach AmazonAthenaFullAccess to the Delta user (results are written to the bucket above).",
    canAutoCreate: false,
  });

  // CloudFormation
  const cfn = await probe(creds, "cloudformation", {
    url: `https://cloudformation.${region}.amazonaws.com/`,
    method: "POST",
    body: new URLSearchParams({ Action: "ListStacks", Version: "2010-05-15" }).toString(),
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
  });
  push({
    key: "cloudformation-permission",
    title: "CloudFormation can create the stack",
    why: "The bucket, catalog databases, bronze table and workgroup are deployed as one CloudFormation stack.",
    status: cfn.ok ? "present" : statusFor(cfn.status),
    detail: cfn.ok ? "CloudFormation accepted a stack listing." : `CloudFormation said ${cfn.status || "no response"}.`,
    fix: "Attach AWSCloudFormationFullAccess plus CAPABILITY_IAM permission to the Delta user.",
    canAutoCreate: false,
  });

  const blocking = items.filter((i) => !i.canAutoCreate && i.status !== "present");
  return {
    provider: "aws",
    connectionId: params.connectionId,
    checkedAt: new Date().toISOString(),
    ready: blocking.length === 0,
    items,
  };
}
