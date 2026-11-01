/**
 * Live inspection of a deployment in the user's own cloud account.
 *
 * The step log records what Delta *did*; this module asks the provider what
 * actually exists right now — the provider's own status string plus every
 * resource it created, with its real name/id and current state.
 *
 *  - AWS   → CloudFormation DescribeStacks + DescribeStackResources
 *  - Azure → ARM deployment GET (provisioningState + outputResources)
 *  - GCP   → existence checks against GCS / BigQuery for each created resource
 *
 * Credentials are only decrypted inside this module.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { signedFetch, type AwsCreds } from "@/lib/cloud/sigv4.server";
import { gcpAccessToken } from "@/lib/cloud/gcp.server";
import { awsFinalizationResource, azureFinalizationResource, gcpFinalizationResource } from "@/lib/deploy/verify";
import type { DeploySpec } from "@/lib/deploy/package";
import { deploymentName } from "@/lib/deploy/templates";
import { XMLParser } from "fast-xml-parser";

type Client = SupabaseClient<Database>;
type Cred = Record<string, unknown>;

export type { LiveResource, LiveDeployment } from "@/lib/deploy/live";
import type { LiveResource, LiveDeployment } from "@/lib/deploy/live";

async function text(res: Response) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

function tag(name: string, body: string) {
  const m = body.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  return m?.[1] ?? null;
}

/** Splits repeated <member>…</member> blocks out of an AWS query-API response. */
function members(body: string): string[] {
  return [...body.matchAll(/<member>([\s\S]*?)<\/member>/g)].map((m) => m[1] ?? "");
}

function awsCreds(cred: Cred, region: string): AwsCreds {
  const accessKeyId = String(cred["accessKeyId"] ?? "");
  const secretAccessKey = String(cred["secretAccessKey"] ?? "");
  if (!accessKeyId || !secretAccessKey) throw new Error("This AWS account is missing an access key ID / secret access key.");
  return {
    accessKeyId,
    secretAccessKey,
    sessionToken: cred["sessionToken"] ? String(cred["sessionToken"]) : undefined,
    region,
  };
}

function awsState(status: string): LiveResource["state"] {
  if (/COMPLETE$/.test(status) && !/ROLLBACK|DELETE/.test(status)) return "healthy";
  if (/IN_PROGRESS$/.test(status)) return "creating";
  if (/FAILED|ROLLBACK/.test(status)) return "failed";
  if (/DELETE_COMPLETE/.test(status)) return "missing";
  return "unknown";
}

function awsConsoleUrl(region: string, type: string, physicalId: string) {
  if (type === "AWS::S3::Bucket") return `https://s3.console.aws.amazon.com/s3/buckets/${physicalId}?region=${region}`;
  if (type.startsWith("AWS::Glue::Database")) return `https://${region}.console.aws.amazon.com/glue/home?region=${region}#/v2/data-catalog/databases`;
  if (type.startsWith("AWS::IAM::Role")) return `https://console.aws.amazon.com/iam/home#/roles/${physicalId.split("/").pop()}`;
  return undefined;
}

async function inspectAws(args: { cred: Cred; region: string; stack: string }): Promise<Omit<LiveDeployment, "deploymentId" | "provider" | "checkedAt">> {
  const creds = awsCreds(args.cred, args.region);
  const url = `https://cloudformation.${args.region}.amazonaws.com/`;
  const call = (params: Record<string, string>) =>
    signedFetch(creds, "cloudformation", {
      url,
      method: "POST",
      body: new URLSearchParams({ Version: "2010-05-15", ...params }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    });

  const stackRes = await call({ Action: "DescribeStacks", StackName: args.stack });
  const stackBody = await text(stackRes);
  if (!stackRes.ok) {
    const missing = /does not exist/i.test(stackBody);
    return {
      providerStatus: missing ? "NOT_FOUND" : `HTTP ${stackRes.status}`,
      status: missing ? "failed" : "unknown",
      externalRef: args.stack,
      detail: (tag("Message", stackBody) ?? stackBody).slice(0, 400),
      resources: [],
    };
  }
  const providerStatus = tag("StackStatus", stackBody) ?? "UNKNOWN";
  const reason = tag("StackStatusReason", stackBody);

  const resRes = await call({ Action: "DescribeStackResources", StackName: args.stack });
  const resBody = await text(resRes);
  if (!resRes.ok) throw new Error(`CloudFormation resources could not be read (${resRes.status}): ${resBody.slice(0, 400)}`);
  const parsed = new XMLParser({ parseTagValue: false, isArray: (name) => name === "member" }).parse(resBody) as { DescribeStackResourcesResponse?: { DescribeStackResourcesResult?: { StackResources?: { member?: Array<{ ResourceType?: string; PhysicalResourceId?: string; ResourceStatus?: string; LogicalResourceId?: string }> } } } };
  const resources: LiveResource[] = (parsed.DescribeStackResourcesResponse?.DescribeStackResourcesResult?.StackResources?.member ?? []).map((member) => {
      const type = member.ResourceType ?? "resource";
      const physical = member.PhysicalResourceId ?? "(not created yet)";
      const status = member.ResourceStatus ?? "UNKNOWN";
      const consoleUrl = awsConsoleUrl(args.region, type, physical);
      return {
        name: physical,
        type,
        state: awsState(status),
        detail: status,
        logicalName: member.LogicalResourceId,
        ...(consoleUrl ? { url: consoleUrl } : {}),
      } satisfies LiveResource;
    });

  return {
    providerStatus,
    status: awsState(providerStatus) === "healthy" ? "succeeded" : awsState(providerStatus) === "creating" ? "running" : awsState(providerStatus) === "failed" ? "failed" : "running",
    externalRef: args.stack,
    detail: reason ?? null,
    resources,
  };
}

async function azureToken(cred: Cred) {
  const tenant = String(cred["tenantId"] ?? "");
  const clientId = String(cred["clientId"] ?? "");
  const secret = String(cred["clientSecret"] ?? "");
  if (!tenant || !clientId || !secret) return null;
  const res = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: secret,
      scope: "https://management.azure.com/.default",
    }),
  });
  if (!res.ok) return null;
  return (await res.json() as { access_token?: string }).access_token ?? null;
}

async function inspectAzure(args: { cred: Cred; deployment: string }): Promise<Omit<LiveDeployment, "deploymentId" | "provider" | "checkedAt">> {
  const { isBlockedTenant, blockedTenantMessage } = await import("@/lib/cloud/tenant-pin");
  if (isBlockedTenant(args.cred["tenantId"])) {
    return {
      providerStatus: "blocked directory",
      status: "failed",
      externalRef: args.deployment,
      detail: blockedTenantMessage(args.cred["tenantId"]),
      resources: [],
      unavailable: blockedTenantMessage(args.cred["tenantId"]),
    };
  }
  const token = await azureToken(args.cred);
  const subscription = String(args.cred["subscriptionId"] ?? "");
  const rg = String(args.cred["resourceGroup"] ?? "");
  if (!token || !subscription || !rg) {

    return {
      providerStatus: "unavailable",
      status: "unknown",
      externalRef: args.deployment,
      detail: "Add an app registration (tenant, client, secret, subscription and resource group) to read live Azure status.",
      resources: [],
      unavailable: "Azure app registration missing",
    };
  }
  const base = args.deployment.startsWith("/subscriptions/") ? `https://management.azure.com${args.deployment}` : `https://management.azure.com/subscriptions/${subscription}/resourcegroups/${rg}/providers/Microsoft.Resources/deployments/${args.deployment}`;
  const res = await fetch(`${base}?api-version=2021-04-01`, { headers: { authorization: `Bearer ${token}` } });
  const body = (await res.json().catch(() => ({}))) as {
    properties?: {
      provisioningState?: string;
      error?: { message?: string };
      outputResources?: Array<{ id?: string }>;
    };
    error?: { message?: string };
  };
  if (!res.ok) {
    return {
      providerStatus: res.status === 404 ? "NotFound" : `HTTP ${res.status}`,
      status: res.status === 404 ? "failed" : "unknown",
      externalRef: args.deployment,
      detail: (body.error?.message ?? "").slice(0, 400) || null,
      resources: [],
    };
  }
  const state = body.properties?.provisioningState ?? "Unknown";

  const opsRes = await fetch(`${base}/operations?api-version=2021-04-01`, { headers: { authorization: `Bearer ${token}` } });
  const ops = (await opsRes.json().catch(() => ({}))) as {
    value?: Array<{
      properties?: {
        provisioningState?: string;
        statusMessage?: unknown;
        targetResource?: { id?: string; resourceName?: string; resourceType?: string };
      };
    }>;
  };
  const seen = new Set<string>();
  const resources: LiveResource[] = [];
  for (const op of ops.value ?? []) {
    const target = op.properties?.targetResource;
    if (!target?.resourceName || seen.has(target.resourceName)) continue;
    seen.add(target.resourceName);
    const st = op.properties?.provisioningState ?? "";
    resources.push({
      name: target.resourceName,
      type: target.resourceType ?? "resource",
      state: st === "Succeeded" ? "healthy" : st === "Failed" ? "failed" : st ? "creating" : "unknown",
      detail: st || undefined,
      ...(target.id ? { url: `https://portal.azure.com/#@/resource${target.id}` } : {}),
    });
  }
  if (resources.length === 0) {
    for (const r of body.properties?.outputResources ?? []) {
      if (!r.id) continue;
      const name = r.id.split("/").pop() ?? r.id;
      resources.push({
        name,
        type: r.id.split("/providers/")[1]?.split("/").slice(0, 2).join("/") ?? "resource",
        state: state === "Succeeded" ? "healthy" : "unknown",
        url: `https://portal.azure.com/#@/resource${r.id}`,
      });
    }
  }

  return {
    providerStatus: state,
    status: state === "Succeeded" ? "succeeded" : state === "Failed" || state === "Canceled" ? "failed" : "running",
    externalRef: args.deployment,
    detail: body.properties?.error?.message ?? null,
    resources,
  };
}

function gcpServiceAccount(cred: Cred) {
  const raw = cred["serviceAccountJson"];
  const sa = (typeof raw === "string" ? JSON.parse(raw) : raw) as
    | { client_email: string; private_key: string; project_id?: string }
    | undefined;
  if (!sa?.client_email || !sa?.private_key) throw new Error("This Google Cloud account is missing a service account JSON key.");
  return sa;
}

/**
 * Google Cloud has no stack object, so each resource Delta created is checked
 * against the live API to confirm it is really there.
 */
async function inspectGcp(args: {
  cred: Cred;
  projectId: string;
  recorded: Array<{ kind: string; id: string }>;
}): Promise<Omit<LiveDeployment, "deploymentId" | "provider" | "checkedAt">> {
  const sa = gcpServiceAccount(args.cred);
  const token = await gcpAccessToken(sa, "https://www.googleapis.com/auth/cloud-platform");
  const auth = { authorization: `Bearer ${token}` };
  const project = args.projectId || String(args.cred["projectId"] ?? "") || sa.project_id || "";

  const resources: LiveResource[] = [];
  for (const r of args.recorded) {
    let url: string | null = null;
    let consoleUrl: string | undefined;
    if (r.kind === "gcs-bucket") {
      url = `https://storage.googleapis.com/storage/v1/b/${encodeURIComponent(r.id)}`;
      consoleUrl = `https://console.cloud.google.com/storage/browser/${r.id}`;
    } else if (r.kind === "bigquery-dataset") {
      const [proj, ds] = r.id.includes(".") ? r.id.split(".") : [project, r.id];
      url = `https://bigquery.googleapis.com/bigquery/v2/projects/${proj}/datasets/${ds}`;
      consoleUrl = `https://console.cloud.google.com/bigquery?project=${proj}&d=${ds}&page=dataset`;
    } else if (r.kind === "bigquery-table") {
      const parts = r.id.split(".");
      const [proj, ds, tbl] = parts.length === 3 ? parts : [project, parts[0], parts[1]];
      url = `https://bigquery.googleapis.com/bigquery/v2/projects/${proj}/datasets/${ds}/tables/${tbl}`;
      consoleUrl = `https://console.cloud.google.com/bigquery?project=${proj}&d=${ds}&t=${tbl}&page=table`;
    } else if (r.kind === "bigquery-schedule") {
      if (!/^projects\/[^/]+\/locations\/[^/]+\/transferConfigs\/[^/]+$/.test(r.id) || (r.id.split("/")[1] !== project && !/^\d+$/.test(r.id.split("/")[1]))) throw new Error("Recorded BigQuery schedule does not belong to the deployment project.");
      url = `https://bigquerydatatransfer.googleapis.com/v1/${r.id}`;
      consoleUrl = `https://console.cloud.google.com/bigquery/scheduled-queries?project=${project}`;
    }
    if (!url) {
      resources.push({ name: r.id, type: r.kind, state: "unknown" });
      continue;
    }
    const res = await fetch(url, { headers: auth });
    resources.push({
      name: r.id,
      type: r.kind,
      state: res.ok ? "healthy" : res.status === 404 ? "missing" : "unknown",
      detail: res.ok ? "verified in the provider" : `provider replied ${res.status}`,
      ...(consoleUrl ? { url: consoleUrl } : {}),
    });
  }

  const allThere = resources.length > 0 && resources.every((r) => r.state === "healthy");
  const anyMissing = resources.some((r) => r.state === "missing");
  return {
    providerStatus: resources.length === 0 ? "no resources recorded" : allThere ? "verified" : anyMissing ? "missing resources" : "partially verified",
    status: allThere ? "succeeded" : anyMissing ? "failed" : "running",
    externalRef: project || null,
    detail: anyMissing ? "One or more resources are no longer present in the project." : null,
    resources,
  };
}

/** Reads the deployment's real state and resource inventory from the provider. */
export async function inspectDeployment(args: {
  sb: Client;
  userId: string;
  workspaceId: string;
  deploymentId: string;
}): Promise<LiveDeployment> {
  const { data: dep } = await args.sb
    .from("cloud_deployments")
    .select("id, workspace_id, provider, mode, status, error, connection_id, external_ref, project_name, resources, validation")
    .eq("id", args.deploymentId)
    .maybeSingle();
  if (!dep) throw new Error("Deployment not found");
  if (dep.workspace_id && dep.workspace_id !== args.workspaceId) throw new Error("That deployment belongs to another workspace.");

  const checkedAt = new Date().toISOString();
  const recorded = Array.isArray(dep.resources) ? (dep.resources as Array<{ kind: string; id: string }>) : [];
  const base = {
    deploymentId: dep.id as string,
    provider: dep.provider as string,
    checkedAt,
  };

  if (!dep.connection_id) {
    return {
      ...base,
      providerStatus: "unavailable",
      status: dep.status as string,
      externalRef: dep.external_ref as string | null,
      detail: null,
      resources: recorded.map((r) => ({ name: r.id, type: r.kind, state: "unknown" as const })),
      unavailable: "This deployment has no cloud account attached.",
    };
  }

  const { loadCredentials } = await import("@/lib/crypto/credentials.server");
  const cred = await loadCredentials(dep.connection_id, { workspaceId: args.workspaceId, userId: args.userId });
  if (!cred) {
    return {
      ...base,
      providerStatus: "unavailable",
      status: dep.status as string,
      externalRef: dep.external_ref as string | null,
      detail: null,
      resources: recorded.map((r) => ({ name: r.id, type: r.kind, state: "unknown" as const })),
      unavailable: "Delta cannot read this cloud account's sign-in details, so live status is unavailable.",
    };
  }

  const { data: conn } = await args.sb
    .from("cloud_connections")
    .select("region")
    .eq("id", dep.connection_id)
    .maybeSingle();

  let live: Omit<LiveDeployment, "deploymentId" | "provider" | "checkedAt">;
  try {
    if (dep.provider === "aws") {
      const region = conn?.region || String(cred["region"] ?? "us-east-1");
      const stack = (dep.external_ref as string | null)?.split("/")[1] ?? recorded.find((r) => r.kind === "cloudformation-stack")?.id ?? (dep.project_name as string);
      live = dep.mode.startsWith("aws-native") ? { providerStatus: "NATIVE", status: "succeeded", externalRef: null, detail: null, resources: [] } : await inspectAws({ cred, region, stack });
      const finalization = awsFinalizationResource(dep.mode);
      if (finalization) {
        live.resources.push(finalization);
        if (dep.mode === "aws-failed") { live.status = "failed"; live.detail = dep.error; }
        else if (live.status === "succeeded") { live.status = "running"; live.detail = "AWS infrastructure completed; source landing and Athena execution have not finished yet."; }
      } else if (live.status === "succeeded") {
        const spec = (dep.validation as unknown as { awsSpec?: DeploySpec } | null)?.awsSpec;
        if (spec) {
          const { verifyAwsObjects } = await import("@/lib/cloud/aws-verify.server");
          const verified = await verifyAwsObjects(awsCreds(cred, spec.region), { bucket: spec.bucket, workgroup: `${deploymentName(spec)}-wg`, databases: [...new Set([spec.bronze.database, ...spec.steps.map((step) => step.target.database)])], tables: [spec.bronze, ...spec.steps.map((step) => step.target)] });
          live.resources.push(...verified.map((resource) => ({ name: resource.id, type: resource.kind, state: resource.status === "created" ? "healthy" as const : resource.status === "missing" ? "missing" as const : "unknown" as const })));
          if (verified.some((resource) => resource.status !== "created")) live.status = "running";
        }
      }
    } else if (dep.provider === "azure") {
      const name = (dep.external_ref as string | null) ?? recorded.find((r) => r.kind === "arm-deployment")?.id ?? (dep.project_name as string);
      live = await inspectAzure({ cred, deployment: name });
      const finalization = azureFinalizationResource(dep.mode);
      if (finalization) {
        live.resources.push(finalization);
        if (dep.mode === "arm-failed") {
          live.status = "failed";
          live.detail = dep.error;
        } else if (live.status === "succeeded") {
          live.status = "running";
          live.detail = "ARM completed; dataset landing and Synapse execution have not finished yet.";
        }
      }
    } else {
      live = await inspectGcp({ cred, projectId: (dep.external_ref as string | null) ?? "", recorded });
      const finalization = gcpFinalizationResource(dep.mode);
      if (finalization) {
        live.resources.push(finalization);
        live.status = dep.mode === "gcp-failed" ? "failed" : "running";
        live.detail = dep.mode === "gcp-failed" ? dep.error : "Source landing and BigQuery execution have not finished yet.";
      }
    }
  } catch (err) {
    return {
      ...base,
      providerStatus: "error",
      status: dep.status as string,
      externalRef: dep.external_ref as string | null,
      detail: err instanceof Error ? err.message : String(err),
      resources: recorded.map((r) => ({ name: r.id, type: r.kind, state: "unknown" as const })),
      unavailable: "The provider could not be reached.",
    };
  }

  // Keep Delta's own record in step with what the provider reports.
  const patch: Record<string, unknown> = {};
  if (live.status !== dep.status && ["succeeded", "failed", "running"].includes(live.status)) {
    patch["status"] = live.status;
    if (live.status !== "running") patch["finished_at"] = checkedAt;
    if (live.detail) patch["error"] = live.detail;
  }
  if (live.resources.length > 0) {
    patch["resources"] = live.resources.map((r) => ({
      kind: r.type,
      id: r.name,
      state: r.state,
      ...(r.logicalName ? { logicalName: r.logicalName } : {}),
    }));
  }
  if (Object.keys(patch).length > 0) {
    await args.sb.from("cloud_deployments").update(patch as never).eq("id", dep.id);
  }

  return { ...base, ...live };
}
