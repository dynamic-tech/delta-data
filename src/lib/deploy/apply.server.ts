/**
 * Direct deployment: takes the generated infrastructure for a finished live load
 * or a medallion pipeline and applies it to the user's own cloud account using
 * their stored (encrypted) credentials.
 *
 *  - AWS   → CloudFormation stack (create/update, then polled to completion)
 *  - Azure → Resource Manager (ARM) template deployment with a service principal,
 *            falling back to storage-key container provisioning
 *  - GCP   → native GCS + BigQuery REST calls (buckets, datasets, layer SQL)
 *
 * Credentials are only ever decrypted inside this module.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { buildDeployPackageFor } from "@/lib/deploy/build.server";
import { buildArmTemplate, buildCloudFormationTemplate, deploymentName } from "@/lib/deploy/templates";
import type { DeploySpec } from "@/lib/deploy/package";
import { signedFetch, type AwsCreds } from "@/lib/cloud/sigv4.server";
import { azureBlobFetch } from "@/lib/cloud/azure.server";
import { gcpAccessToken } from "@/lib/cloud/gcp.server";
import type { TenantPin } from "@/lib/cloud/tenant-pin";
import { VERIFY_WINDOW_MS } from "@/lib/deploy/verify";


type Client = SupabaseClient<Database>;
type Cred = Record<string, unknown>;
type Log = (step: string, message: string, opts?: { level?: "info" | "warn" | "error"; detail?: unknown }) => Promise<void>;

const TERMINAL_OK = ["CREATE_COMPLETE", "UPDATE_COMPLETE"];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bodyText(res: Response) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

function xml(tag: string, body: string) {
  const m = body.match(new RegExp(`<${tag}>([^<]*)</${tag}>`));
  return m?.[1] ?? null;
}

export type DeploymentOutcome = {
  deploymentId: string;
  status: "succeeded" | "failed" | "running";
  mode: string;
  provider: string;
  externalRef: string | null;
  resources: Array<{ kind: string; id: string }>;
  error: string | null;
};

/* ------------------------------------------------------------------ AWS ---- */

function awsCreds(cred: Cred, region: string): AwsCreds {
  const accessKeyId = String(cred["accessKeyId"] ?? "");
  const secretAccessKey = String(cred["secretAccessKey"] ?? "");
  if (!accessKeyId || !secretAccessKey) throw new Error("This AWS provider is missing an access key ID / secret access key.");
  return {
    accessKeyId,
    secretAccessKey,
    sessionToken: cred["sessionToken"] ? String(cred["sessionToken"]) : undefined,
    region,
  };
}

/** Resolve the globally-unique S3 bucket name, checking availability with AWS before using it. */
async function resolveAwsNames(spec: DeploySpec, cred: Cred, creds: AwsCreds, seed: string, log: Log) {
  const { pickAvailableName, s3BucketAvailable } = await import("@/lib/cloud/naming.server");
  const { validateName } = await import("@/lib/cloud/naming");

  const existing = (spec.bucket || String(cred["bucket"] ?? "")).trim().toLowerCase();
  if (existing) {
    const check = validateName("s3-bucket", existing);
    if (!check.ok) throw new Error(`The saved bucket name “${existing}” cannot be used: ${check.message}`);
    spec.bucket = existing;
    return { bucket: existing };
  }

  const picked = await pickAvailableName("s3-bucket", `delta-${spec.projectName}`, seed, (n) =>
    s3BucketAvailable(creds, n),
  );
  if (!picked.available) {
    throw new Error(
      `Could not find a free S3 bucket name (tried ${picked.tried.join(", ")})${picked.reason ? `: ${picked.reason}` : ""}.`,
    );
  }
  spec.bucket = picked.name;
  await log("names", `Reserved S3 bucket name ${picked.name}`);
  return { bucket: picked.name };
}

/** Builds silver and gold for real by running each step's SQL through Athena. */
async function applyAthenaSteps(
  spec: DeploySpec,
  cred: Cred,
  region: string,
  log: Log,
): Promise<Array<{ kind: string; id: string; status: string }>> {
  if (spec.steps.length === 0) {
    await log("athena:steps", "No transformation steps to run — only storage and the bronze table were provisioned", {
      level: "warn",
    });
    return [];
  }
  const { executeWarehouseSql } = await import("@/lib/cloud/query.server");
  const out: Array<{ kind: string; id: string; status: string }> = [];
  for (const step of spec.steps) {
    const label = `${step.target.database}.${step.target.table}`;
    await log("athena:run", `Running ${step.layer} step ${label} in Athena`);
    const result = await executeWarehouseSql(
      { provider: "aws", credentials: cred, region, workBucket: spec.bucket },
      step.sql,
      { database: step.target.database, stepName: `${step.layer}_${step.target.table}` },
    );
    await log("athena:run", `${label} built — ${result.note ?? `query ${result.externalRef ?? "complete"}`}`);
    out.push({ kind: `glue-${step.layer}-table`, id: label, status: "created" });
  }
  return out;
}

async function applyAws(spec: DeploySpec, cred: Cred, log: Log) {
  const region = spec.region || String(cred["region"] ?? "us-east-1");
  const creds = awsCreds(cred, region);
  const names = await resolveAwsNames(spec, cred, creds, `${creds.accessKeyId}:${spec.projectName}`, log);
  const stackName = deploymentName(spec);
  const template = JSON.stringify(buildCloudFormationTemplate(spec));
  const url = `https://cloudformation.${region}.amazonaws.com/`;


  const call = async (params: Record<string, string>) => {
    const body = new URLSearchParams({ Version: "2010-05-15", ...params }).toString();
    return signedFetch(creds, "cloudformation", {
      url,
      method: "POST",
      body,
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    });
  };

  await log("cfn:submit", `Submitting CloudFormation stack ${stackName} in ${region}`);
  let res = await call({
    Action: "CreateStack",
    StackName: stackName,
    TemplateBody: template,
    "Capabilities.member.1": "CAPABILITY_IAM",
    OnFailure: "DO_NOTHING",
  });
  let text = await bodyText(res);

  if (!res.ok && text.includes("AlreadyExistsException")) {
    await log("cfn:submit", "Stack already exists — submitting an update instead");
    res = await call({
      Action: "UpdateStack",
      StackName: stackName,
      TemplateBody: template,
      "Capabilities.member.1": "CAPABILITY_IAM",
    });
    text = await bodyText(res);
    if (!res.ok && /No updates are to be performed/i.test(text)) {
      await log("cfn:submit", "Stack is already up to date");
      return {
        status: "succeeded" as const,
        externalRef: stackName,
        resources: await finishAws(spec, cred, creds, stackName, region, log),
        names,
      };
    }
  }
  if (!res.ok) throw new Error(`CloudFormation rejected the deployment (${res.status}): ${text.slice(0, 600)}`);

  const stackId = xml("StackId", text) ?? stackName;
  await log("cfn:submit", `Stack accepted: ${stackId}`);

  for (let i = 0; i < 18; i++) {
    await sleep(4000);
    const d = await call({ Action: "DescribeStacks", StackName: stackName });
    const dt = await bodyText(d);
    const status = xml("StackStatus", dt) ?? "UNKNOWN";
    await log("cfn:poll", `Stack status: ${status}`);
    if (TERMINAL_OK.includes(status)) {
      return {
        status: "succeeded" as const,
        externalRef: stackId,
        resources: await finishAws(spec, cred, creds, stackName, region, log),
        names,
      };
    }
    if (/FAILED|ROLLBACK_COMPLETE/.test(status)) {
      const reason = xml("StatusReason", dt) ?? status;
      throw new Error(`CloudFormation deployment ${status}: ${reason}`);
    }
  }
  await log("cfn:poll", "Still provisioning — use Refresh status to check again", { level: "warn" });
  return {
    status: "running" as const,
    externalRef: stackId,
    resources: [{ kind: "cloudformation-stack", id: stackName, status: "creating" }],
    names,
  };
}

/**
 * Reads every object back from AWS, then runs the silver/gold SQL for real.
 * Nothing is reported as created unless AWS confirmed it.
 */
async function finishAws(
  spec: DeploySpec,
  cred: Cred,
  creds: AwsCreds,
  stackName: string,
  region: string,
  log: Log,
): Promise<Array<{ kind: string; id: string; status?: string }>> {
  const { verifyAwsObjects } = await import("@/lib/cloud/aws-verify.server");
  await log("aws:verify", "Asking AWS which objects actually exist");
  const verified = await verifyAwsObjects(creds, {
    bucket: spec.bucket,
    workgroup: `${stackName}-wg`,
    databases: Array.from(
      new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database].filter(Boolean) as string[]),
    ),
    tables: [{ database: spec.bronze.database, table: spec.bronze.table }],
  });
  for (const r of verified) {
    if (r.status !== "created") {
      await log("aws:verify", `${r.kind} ${r.id} is ${r.status === "missing" ? "not there" : "not visible to these keys"}`, {
        level: "warn",
      });
    }
  }

  const resources: Array<{ kind: string; id: string; status?: string }> = [
    { kind: "cloudformation-stack", id: stackName, status: "created" },
    ...verified,
  ];

  const bucketOk = verified.some((r) => r.kind === "s3-bucket" && r.status === "created");
  if (!bucketOk) {
    await log(
      "athena:skipped",
      "The S3 bucket could not be confirmed, so the silver and gold tables have NOT been built in AWS yet.",
      { level: "warn" },
    );
    return resources;
  }
  resources.push(...(await applyAthenaSteps(spec, cred, region, log)));
  return resources;
}

/* ------------------------------------------------------------------ GCP ---- */

function gcpServiceAccount(cred: Cred) {
  const raw = cred["serviceAccountJson"];
  const sa = (typeof raw === "string" ? JSON.parse(raw) : raw) as
    | { client_email: string; private_key: string; project_id?: string }
    | undefined;
  if (!sa?.client_email || !sa?.private_key) throw new Error("This Google Cloud provider is missing a service account JSON key.");
  return sa;
}

async function applyGcp(spec: DeploySpec, cred: Cred, log: Log) {
  const sa = gcpServiceAccount(cred);
  const projectId = spec.gcpProjectId || String(cred["projectId"] ?? "") || sa.project_id;
  if (!projectId) throw new Error("This Google Cloud provider is missing a project id.");
  const location = (spec.region || String(cred["region"] ?? "US")).toUpperCase();
  const token = await gcpAccessToken(sa, "https://www.googleapis.com/auth/cloud-platform");
  const auth = { authorization: `Bearer ${token}` };
  const resources: Array<{ kind: string; id: string }> = [];

  await log("gcs:bucket", `Ensuring bucket gs://${spec.bucket}`);
  const check = await fetch(`https://storage.googleapis.com/storage/v1/b/${spec.bucket}`, { headers: auth });
  if (check.status === 404) {
    const created = await fetch(`https://storage.googleapis.com/storage/v1/b?project=${projectId}`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ name: spec.bucket, location, storageClass: "STANDARD" }),
    });
    if (!created.ok) throw new Error(`Creating gs://${spec.bucket} failed (${created.status}): ${await bodyText(created)}`);
  } else if (!check.ok) {
    throw new Error(`Bucket check failed (${check.status}): ${await bodyText(check)}`);
  }
  resources.push({ kind: "gcs-bucket", id: spec.bucket });

  const datasets = Array.from(
    new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database].filter(Boolean) as string[]),
  );
  for (const ds of datasets) {
    await log("bq:dataset", `Ensuring BigQuery dataset ${projectId}.${ds}`);
    const res = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/datasets`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({ datasetReference: { datasetId: ds, projectId }, location }),
    });
    if (!res.ok) {
      const msg = await bodyText(res);
      if (!/already exists|Already Exists/i.test(msg)) throw new Error(`BigQuery dataset ${ds} failed: ${msg}`);
    }
    resources.push({ kind: "bigquery-dataset", id: `${projectId}.${ds}` });
  }

  for (const step of spec.steps) {
    await log("bq:sql", `Applying ${step.layer} step ${step.name} → ${step.target.database}.${step.target.table}`);
    const job = await fetch(`https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/jobs`, {
      method: "POST",
      headers: { ...auth, "content-type": "application/json" },
      body: JSON.stringify({
        configuration: { query: { query: step.sql, useLegacySql: false } },
        jobReference: { projectId, location },
      }),
    });
    const jt = await bodyText(job);
    if (!job.ok) throw new Error(`BigQuery job for ${step.name} failed: ${jt.slice(0, 500)}`);
    const jobId = (JSON.parse(jt) as { jobReference?: { jobId?: string } }).jobReference?.jobId;
    for (let i = 0; i < 15 && jobId; i++) {
      await sleep(2000);
      const st = await fetch(
        `https://bigquery.googleapis.com/bigquery/v2/projects/${projectId}/jobs/${jobId}?location=${location}`,
        { headers: auth },
      );
      const sj = (await st.json()) as { status?: { state?: string; errorResult?: { message?: string } } };
      if (sj.status?.errorResult) throw new Error(`BigQuery job ${step.name} failed: ${sj.status.errorResult.message}`);
      if (sj.status?.state === "DONE") break;
    }
    resources.push({ kind: "bigquery-table", id: `${projectId}.${step.target.database}.${step.target.table}` });
  }

  if (spec.scheduleCron) {
    await log(
      "schedule",
      "Schedule not applied automatically: enable the BigQuery Data Transfer API and create a scheduled query, or run the generated Terraform.",
      { level: "warn" },
    );
  }

  return { status: "succeeded" as const, externalRef: projectId, resources };
}

/* ---------------------------------------------------------------- Azure ---- */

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
  if (!res.ok) throw new Error(`Azure sign-in failed (${res.status}): ${(await bodyText(res)).slice(0, 400)}`);
  return (await res.json() as { access_token: string }).access_token;
}

/** Resolve the globally-unique Azure names, checking availability with Azure before using them. */
async function resolveAzureNames(
  spec: DeploySpec,
  cred: Cred,
  token: string,
  subscription: string,
  seed: string,
  log: Log,
) {
  const {
    azureKeyVaultAvailable,
    azureStorageAccountAvailable,
    azureSynapseWorkspaceAvailable,
    pickAvailableName,
  } = await import("@/lib/cloud/naming.server");

  const existingAccount = (spec.azureAccount || String(cred["storageAccount"] ?? "")).replace(/[^a-z0-9]/g, "").slice(0, 24);
  let storageAccount = existingAccount;
  if (!storageAccount) {
    const picked = await pickAvailableName("azure-storage-account", `delta${spec.projectName}`, seed, (n) =>
      azureStorageAccountAvailable(token, subscription, n),
    );
    if (!picked.available) {
      throw new Error(
        `Could not find a free storage account name (tried ${picked.tried.join(", ")})${picked.reason ? `: ${picked.reason}` : ""}.`,
      );
    }
    storageAccount = picked.name;
    await log("names", `Reserved storage account name ${storageAccount}`);
  }

  const vaultPick = await pickAvailableName(
    "azure-key-vault",
    `delta-${spec.projectName}-kv`,
    seed,
    (n) => azureKeyVaultAvailable(token, subscription, n),
  );
  const workspacePick = await pickAvailableName(
    "azure-synapse-workspace",
    `delta-${spec.projectName}-syn`,
    seed,
    (n) => azureSynapseWorkspaceAvailable(token, subscription, n),
  );

  const keyVault = spec.azureKeyVault || (vaultPick.available ? vaultPick.name : null);
  const synapseWorkspace = spec.azureSynapseWorkspace || (workspacePick.available ? workspacePick.name : null);
  if (!keyVault) await log("names", `Skipping Key Vault: no free name available (${vaultPick.reason ?? "name taken"})`, { level: "warn" });
  if (!synapseWorkspace) {
    await log("names", `Skipping Synapse workspace: no free name available (${workspacePick.reason ?? "name taken"})`, {
      level: "warn",
    });
  }
  return { storageAccount, keyVault, synapseWorkspace };
}

/** Creates the Synapse linked service, the medallion pipeline and its schedule, then runs it once. */
async function applySynapseObjects(
  spec: DeploySpec,
  cred: Cred,
  workspace: string,
  log: Log,
): Promise<Array<{ kind: string; id: string; status: string }>> {
  const {
    azureAccessToken,
    ensureScheduleTrigger,
    ensureScriptPipeline,
    ensureServerlessLinkedService,
    runPipelineAndWait,
    synapseAuthFrom,
  } = await import("@/lib/cloud/synapse.server");

  const auth = synapseAuthFrom(cred as Record<string, unknown>);
  if (!auth) return [];
  const target = { ...auth, workspace };
  const out: Array<{ kind: string; id: string; status: string }> = [];

  await log("synapse:auth", `Signing in to Synapse workspace ${workspace}`);
  const token = await azureAccessToken(auth, "dev");
  await ensureServerlessLinkedService(target, token);
  out.push({ kind: "synapse-linked-service", id: "DeltaServerlessSql", status: "created" });

  const scripts = spec.steps.map((s) => ({
    name: `${s.layer}_${s.target.table}`.replace(/[^A-Za-z0-9_ ]+/g, "_").slice(0, 55),
    sql: s.sql,
  }));
  if (scripts.length === 0) {
    await log("synapse:pipeline", "No transformation steps to deploy — only storage was provisioned", { level: "warn" });
    return out;
  }

  const pipelineName = `delta_${deploymentName(spec).replace(/-/g, "_")}`.slice(0, 60);
  await log("synapse:pipeline", `Creating Synapse pipeline ${pipelineName} with ${scripts.length} script step(s)`);
  await ensureScriptPipeline(target, token, pipelineName, scripts);
  out.push({ kind: "synapse-pipeline", id: pipelineName, status: "created" });

  await log("synapse:run", `Starting ${pipelineName} so the silver/gold tables are really built`);
  const run = await runPipelineAndWait(target, token, pipelineName);
  if (run.status !== "Succeeded") {
    throw new Error(
      `Synapse pipeline run ${run.runId} finished as ${run.status}${run.message ? `: ${run.message}` : ""}. Nothing beyond storage was created.`,
    );
  }
  await log("synapse:run", `Pipeline run ${run.runId} succeeded in ${Math.round(run.durationMs / 1000)}s`);
  out.push({ kind: "synapse-pipeline-run", id: run.runId, status: "succeeded" });
  for (const s of spec.steps) {
    out.push({ kind: `synapse-${s.layer}-table`, id: `${s.target.database}.${s.target.table}`, status: "created" });
  }

  if (spec.scheduleCron) {
    const triggerName = `${pipelineName}_trigger`.slice(0, 60);
    await log("synapse:trigger", `Creating schedule trigger ${triggerName} (${spec.scheduleCron})`);
    await ensureScheduleTrigger(target, token, triggerName, pipelineName, spec.scheduleCron);
    out.push({ kind: "synapse-trigger", id: triggerName, status: "started" });
  }
  return out;
}

async function applyAzure(spec: DeploySpec, cred: Cred, log: Log, pin: TenantPin) {
  const container = spec.prefix || "bronze";
  const hasServicePrincipal = Boolean(cred["tenantId"] && cred["clientId"] && cred["clientSecret"] && cred["subscriptionId"]);

  if (hasServicePrincipal) {
    // Blocked directories, pin mismatches and wrong subscriptions stop here — before anything is created.
    const { resolveAzureTarget, validateArmTemplate } = await import("@/lib/cloud/azure-target.server");
    const target = await resolveAzureTarget({
      cred,
      pin,
      ...(spec.azureResourceGroup ? { resourceGroup: spec.azureResourceGroup } : {}),
      log,
    });
    const token = target.token;
    const subscription = target.subscriptionId;
    const resourceGroup = target.resourceGroup;

    const seed = `${subscription}:${spec.projectName}`;
    const names = await resolveAzureNames(spec, cred, token, subscription, seed, log);
    const account = names.storageAccount;
    const name = deploymentName(spec);
    const template = buildArmTemplate(spec, names);

    await log("arm:validate", `Asking Azure to validate ${name} before deploying`);
    const armCheck = await validateArmTemplate(target, name, template);
    if (!armCheck.ok) throw new Error(`Azure template validation failed, nothing was deployed: ${armCheck.message}`);
    await log("arm:validate", "Azure accepted the template");

    await log(
      "arm:submit",
      `Submitting ARM deployment ${name} to resource group ${resourceGroup} in subscription ${target.subscriptionName ?? subscription} (directory ${target.tenantId})`,
    );
    const url = `https://management.azure.com/subscriptions/${subscription}/resourcegroups/${resourceGroup}/providers/Microsoft.Resources/deployments/${name}?api-version=2021-04-01`;
    const put = await fetch(url, {
      method: "PUT",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ properties: { mode: "Incremental", template } }),
    });
    const pt = await bodyText(put);
    if (!put.ok) throw new Error(`Azure rejected the deployment (${put.status}): ${pt.slice(0, 600)}`);


    for (let i = 0; i < 18; i++) {
      await sleep(4000);
      const st = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
      const sj = (await st.json()) as { properties?: { provisioningState?: string; error?: { message?: string } } };
      const state = sj.properties?.provisioningState ?? "Unknown";
      await log("arm:poll", `Deployment state: ${state}`);
      if (state === "Succeeded") {
        const resources: Array<{ kind: string; id: string; status?: string }> = [
          { kind: "arm-deployment", id: name, status: "succeeded" },
          { kind: "storage-account", id: account, status: "created" },
          { kind: "blob-container", id: container, status: "created" },
          { kind: "blob-container", id: "silver", status: "created" },
          { kind: "blob-container", id: "gold", status: "created" },
        ];
        if (names.keyVault) resources.push({ kind: "key-vault", id: names.keyVault, status: "created" });
        if (names.synapseWorkspace) {
          resources.push({ kind: "synapse-workspace", id: names.synapseWorkspace, status: "created" });
          resources.push(...(await applySynapseObjects(spec, cred, names.synapseWorkspace, log)));
        } else {
          await log(
            "synapse:skipped",
            "No Synapse workspace was created, so the silver and gold tables have NOT been built in Azure yet.",
            { level: "warn" },
          );
        }
        return {
          status: "succeeded" as const,
          externalRef: name,
          resources,
          mode: "arm",
          names,
        };
      }
      if (state === "Failed" || state === "Canceled") {
        throw new Error(`Azure deployment ${state}: ${sj.properties?.error?.message ?? "see the Azure activity log"}`);
      }
    }
    await log("arm:poll", "Still provisioning — use Refresh status to check again", { level: "warn" });
    return { status: "running" as const, externalRef: name, resources: [{ kind: "arm-deployment", id: name }], mode: "arm" };
  }

  // Fallback: no service principal — provision what a storage account key allows.
  const account = (spec.azureAccount || String(cred["storageAccount"] ?? "")).replace(/[^a-z0-9]/g, "").slice(0, 24);
  const key = String(cred["storageAccountKey"] ?? "");
  if (!account || !key) {
    throw new Error(
      "Azure deployment needs either a service principal (tenant ID, client ID, client secret, subscription ID, resource group) or a storage account name and key.",
    );
  }
  await log("blob:container", `Ensuring container ${container} on ${account}`);
  const res = await azureBlobFetch(
    account,
    key,
    "PUT",
    `https://${account}.blob.core.windows.net/${container}?restype=container`,
  );
  if (!res.ok && res.status !== 409) {
    throw new Error(`Creating container ${container} failed (${res.status}): ${(await bodyText(res)).slice(0, 400)}`);
  }
  await log(
    "arm:skipped",
    "Storage was provisioned with the account key. Add a service principal to let Delta deploy the full ARM template (Synapse/schedule resources).",
    { level: "warn" },
  );
  return {
    status: "succeeded" as const,
    externalRef: account,
    resources: [
      { kind: "storage-account", id: account },
      { kind: "blob-container", id: container },
    ],
    mode: "storage-key",
  };
}

/* ------------------------------------------------------------ orchestrator */

export async function executeDeployment(args: {
  sb: Client;
  userId: string;
  workspaceId: string;
  connectionId: string;
  loadRunId?: string;
  pipelineId?: string;
}): Promise<DeploymentOutcome> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const pkg = await buildDeployPackageFor(args.sb, args.userId, args.workspaceId, {
    ...(args.loadRunId ? { loadRunId: args.loadRunId } : {}),
    ...(args.pipelineId ? { pipelineId: args.pipelineId } : {}),
  });
  const spec = pkg.spec;

  const { data: conn } = await args.sb
    .from("cloud_connections")
    .select("id, provider, region, scope, user_id, workspace_id, tenant_id, subscription_id")
    .eq("id", args.connectionId)
    .maybeSingle();
  if (!conn) throw new Error("That cloud provider set-up was not found.");
  if (conn.provider !== spec.provider) {
    throw new Error(`This deployment targets ${spec.provider.toUpperCase()} but the selected provider is ${String(conn.provider).toUpperCase()}.`);
  }
  if (conn.region) spec.region = spec.region || conn.region;
  const pin: TenantPin = {
    tenantId: (conn.tenant_id as string | null) ?? null,
    subscriptionId: (conn.subscription_id as string | null) ?? null,
  };

  const { loadCredentials } = await import("@/lib/crypto/credentials.server");
  const cred = await loadCredentials(args.connectionId, { workspaceId: args.workspaceId, userId: args.userId });
  if (!cred) throw new Error("No credentials are stored for that provider yet. Add them on the Connections page.");

  // The generated Terraform / YAML / ARM is validated before it can reach a cloud account.
  const { validateDeployFiles, validationSummary } = await import("@/lib/deploy/validate");
  const validation = validateDeployFiles(pkg.files);

  const mode = spec.provider === "aws" ? "cloudformation" : spec.provider === "azure" ? "arm" : "native";
  const startedAt = new Date();
  const { data: dep, error: depErr } = await args.sb
    .from("cloud_deployments")
    .insert({
      workspace_id: args.workspaceId,
      user_id: args.userId,
      connection_id: args.connectionId,
      provider: spec.provider,
      mode,
      status: "running",
      project_name: spec.projectName,
      load_run_id: args.loadRunId ?? null,
      pipeline_id: args.pipelineId ?? null,
      files: pkg.files as never,
      validation: validation as never,
      needs_fix: false,
      verify_deadline_at: new Date(startedAt.getTime() + VERIFY_WINDOW_MS).toISOString(),
    })
    .select("id")
    .single();
  if (depErr || !dep) throw new Error(depErr?.message ?? "Could not start the deployment");


  const log: Log = async (step, message, opts) => {
    await supabaseAdmin.from("cloud_deployment_events").insert({
      deployment_id: dep.id,
      workspace_id: args.workspaceId,
      step,
      level: opts?.level ?? "info",
      message,
      detail: (opts?.detail ?? null) as never,
    });
  };

  try {
    await log("validate", validationSummary(validation), { level: validation.ok ? "info" : "error", detail: validation });
    if (!validation.ok) {
      throw new Error(
        `${validationSummary(validation)} Nothing was deployed. ` +
          validation.issues
            .filter((i) => i.level === "error")
            .slice(0, 5)
            .map((i) => `${i.file}: ${i.message}`)
            .join(" | "),
      );
    }

    const result =
      spec.provider === "aws"
        ? await applyAws(spec, cred, log)
        : spec.provider === "gcp"
          ? await applyGcp(spec, cred, log)
          : await applyAzure(spec, cred, log, pin);


    const finalMode = (result as { mode?: string }).mode ?? mode;
    const chosen = (result as { names?: Record<string, string | null> }).names;
    if (chosen && args.pipelineId) {
      // Reuse the same globally-unique names on every later run and in generated code.
      const { data: p } = await args.sb.from("pipelines").select("config").eq("id", args.pipelineId).maybeSingle();
      const cfg = (p?.config ?? {}) as Record<string, unknown>;
      await args.sb
        .from("pipelines")
        .update({
          config: {
            ...cfg,
            [spec.provider]: { ...(cfg[spec.provider] as object | undefined), ...chosen },
          } as never,
        })
        .eq("id", args.pipelineId);
    }
    // The apply step finished — but success is only claimed once the provider
    // confirms the resources exist, so the record stays "running" until then.
    await args.sb
      .from("cloud_deployments")
      .update({
        status: "running",
        mode: finalMode,
        external_ref: result.externalRef,
        resources: result.resources as never,
        finished_at: null,
      })
      .eq("id", dep.id);

    await log("verify", "Checking the provider for the resources that were just requested");
    const { verifyDeployment } = await import("@/lib/deploy/verify.server");
    let verdict: { status: "succeeded" | "failed" | "running"; reason: string } = {
      status: "running",
      reason: "Verification pending",
    };
    try {
      verdict = await verifyDeployment({
        sb: args.sb,
        userId: args.userId,
        workspaceId: args.workspaceId,
        deploymentId: dep.id,
      });
    } catch (err) {
      await log("verify", err instanceof Error ? err.message : "Could not verify the resources yet", { level: "warn" });
    }
    await log("done", `Deployment ${verdict.status}: ${verdict.reason}`);
    return {
      deploymentId: dep.id,
      status: verdict.status,
      mode: finalMode,
      provider: spec.provider,
      externalRef: result.externalRef,
      resources: result.resources,
      error: verdict.status === "failed" ? verdict.reason : null,
    };

  } catch (err) {
    const message = err instanceof Error ? err.message : "Deployment failed";
    await log("failed", message, { level: "error" });
    await args.sb
      .from("cloud_deployments")
      .update({ status: "failed", error: message, finished_at: new Date().toISOString() })
      .eq("id", dep.id);
    return {
      deploymentId: dep.id,
      status: "failed",
      mode,
      provider: spec.provider,
      externalRef: null,
      resources: [],
      error: message,
    };
  }
}

/** Re-check a deployment that was still provisioning when the request returned. */
export async function refreshDeploymentStatus(args: {
  sb: Client;
  userId: string;
  workspaceId: string;
  deploymentId: string;
}) {
  const { data: dep } = await args.sb
    .from("cloud_deployments")
    .select("id, provider, mode, status, connection_id, external_ref, project_name")
    .eq("id", args.deploymentId)
    .maybeSingle();
  if (!dep) throw new Error("Deployment not found");
  if (dep.status !== "running" || !dep.connection_id || !dep.external_ref) return { status: dep.status };

  const { loadCredentials } = await import("@/lib/crypto/credentials.server");
  const cred = await loadCredentials(dep.connection_id, { workspaceId: args.workspaceId, userId: args.userId });
  if (!cred) return { status: dep.status };

  let status = dep.status;
  let error: string | null = null;

  if (dep.provider === "aws") {
    const { data: conn } = await args.sb.from("cloud_connections").select("region").eq("id", dep.connection_id).maybeSingle();
    const region = conn?.region || String(cred["region"] ?? "us-east-1");
    const res = await signedFetch(awsCreds(cred, region), "cloudformation", {
      url: `https://cloudformation.${region}.amazonaws.com/`,
      method: "POST",
      body: new URLSearchParams({
        Version: "2010-05-15",
        Action: "DescribeStacks",
        StackName: dep.external_ref,
      }).toString(),
      headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    });
    const t = await bodyText(res);
    const st = xml("StackStatus", t) ?? "UNKNOWN";
    if (TERMINAL_OK.includes(st)) status = "succeeded";
    else if (/FAILED|ROLLBACK_COMPLETE/.test(st)) {
      status = "failed";
      error = xml("StatusReason", t) ?? st;
    }
  } else if (dep.provider === "azure") {
    const token = await azureToken(cred);
    const subscription = String(cred["subscriptionId"] ?? "");
    const rg = String(cred["resourceGroup"] ?? "");
    if (token && subscription && rg) {
      const res = await fetch(
        `https://management.azure.com/subscriptions/${subscription}/resourcegroups/${rg}/providers/Microsoft.Resources/deployments/${dep.external_ref}?api-version=2021-04-01`,
        { headers: { authorization: `Bearer ${token}` } },
      );
      const sj = (await res.json()) as { properties?: { provisioningState?: string; error?: { message?: string } } };
      const state = sj.properties?.provisioningState;
      if (state === "Succeeded") status = "succeeded";
      else if (state === "Failed" || state === "Canceled") {
        status = "failed";
        error = sj.properties?.error?.message ?? state;
      }
    }
  }

  if (status !== dep.status) {
    await args.sb
      .from("cloud_deployments")
      .update({ status, error, finished_at: status === "running" ? null : new Date().toISOString() })
      .eq("id", dep.id);
  }
  return { status, error };
}
