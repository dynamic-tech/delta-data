import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "@/lib/cloud/naming";
import { assertDeployResourceNames } from "./resource-names";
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
import { BigQueryJobPending, ensureBigQueryDataset, ensureGcpSchedule, gcpAccessToken, normalizeGcpLocation, submitBigQueryJob } from "@/lib/cloud/gcp.server";
import type { TenantPin } from "@/lib/cloud/tenant-pin";
import { azureFinalizationLeaseExpired, VERIFY_WINDOW_MS } from "@/lib/deploy/verify";
import { XMLParser } from "fast-xml-parser";
import { readDatasetFile } from "@/lib/public-dataset.server";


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
  const parsed = new XMLParser({ parseTagValue: false }).parse(body) as unknown;
  const find = (value: unknown): string | null => {
    if (!value || typeof value !== "object") return null;
    const object = value as Record<string, unknown>;
    if (typeof object[tag] === "string") return object[tag];
    for (const child of Object.values(object)) {
      const found = find(child);
      if (found !== null) return found;
    }
    return null;
  };
  return find(parsed);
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
      { provider: "aws", credentials: cred, region, workBucket: spec.bucket, athenaWorkgroup: `${deploymentName(spec)}wg` },
      step.sql,
      { database: step.target.database, stepName: `${step.layer}_${step.target.table}` },
    );
    await log("athena:run", `${label} built — ${result.note ?? `query ${result.externalRef ?? "complete"}`}`);
    out.push({ kind: `glue-${step.layer}-table`, id: label, status: "created" });
  }
  return out;
}

async function applyAws(spec: DeploySpec, cred: Cred, log: Log, hooks: { landSource: (spec: DeploySpec, cred: Cred) => Promise<void>; submitted: (id: string | null, spec: DeploySpec, mode: string) => Promise<void> }) {
  const region = spec.region || String(cred["region"] ?? "us-east-1");
  spec.region = region;
  const creds = awsCreds(cred, region);
  const names = { ...await resolveAwsNames(spec, cred, creds, `${creds.accessKeyId}:${spec.projectName}`, log), workgroup: `${deploymentName(spec)}wg` };
  const stackName = deploymentName(spec);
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

  const existingTemplate = await call({ Action: "GetTemplate", StackName: stackName });
  const existingText = await bodyText(existingTemplate);
  if (!existingTemplate.ok && !/does not exist/i.test(existingText)) throw new Error(`Cannot inspect CloudFormation stack ${stackName}: ${existingText.slice(0, 500)}`);
  const managed = existingTemplate.ok ? (JSON.parse(xml("TemplateBody", existingText) ?? "{}") as { Resources?: Record<string, unknown> }).Resources ?? {} : {};
  const { verifyAwsObjects } = await import("@/lib/cloud/aws-verify.server");
  const databases = [...new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database, ...spec.steps.map((step) => step.target.database)].filter(Boolean) as string[])];
  const existing = await verifyAwsObjects(creds, { bucket: spec.bucket, workgroup: `${stackName}wg`, databases, tables: [{ database: spec.bronze.database, table: spec.bronze.table }] });
  if (existing.some((resource) => resource.status === "no-permission")) throw new Error("AWS resource ownership could not be checked with these credentials. Grant S3, Glue and Athena read permissions before deploying.");
  const present = (kind: string, id: string) => existing.some((resource) => resource.kind === kind && resource.id === id && resource.status === "created");
  const definition = buildCloudFormationTemplate(spec, {
    bucket: present("s3-bucket", spec.bucket) && !managed.DataLakeBucket,
    databases: databases.filter((database, index) => present("glue-database", database) && !managed[`GlueDatabase${index}`]),
    bronzeTable: present("glue-table", `${spec.bronze.database}.${spec.bronze.table}`) && !managed.BronzeTable,
    workgroup: present("athena-workgroup", `${stackName}wg`) && !managed.AthenaWorkgroup,
  });
  if (Object.keys(definition.Resources as object).length === 0) {
    await hooks.submitted(null, spec, "aws-native-finishing");
    return { status: "succeeded" as const, externalRef: null, resources: await finishAws(spec, cred, creds, stackName, region, log, hooks.landSource, false), mode: "aws-native", names };
  }
  const template = JSON.stringify(definition);

  await log("cfn:submit", `Submitting CloudFormation stack ${stackName} in ${region}`);
  let res = await call({
    Action: "CreateStack",
    StackName: stackName,
    TemplateBody: template,
    "Capabilities.member.1": "CAPABILITY_NAMED_IAM",
    OnFailure: "DO_NOTHING",
    ClientRequestToken: crypto.randomUUID(),
  });
  let text = await bodyText(res);

  if (!res.ok && text.includes("AlreadyExistsException")) {
    await log("cfn:submit", "Stack already exists — submitting an update instead");
    res = await call({
      Action: "UpdateStack",
      StackName: stackName,
      TemplateBody: template,
      "Capabilities.member.1": "CAPABILITY_NAMED_IAM",
      ClientRequestToken: crypto.randomUUID(),
    });
    text = await bodyText(res);
    if (!res.ok && /No updates are to be performed/i.test(text)) {
      await log("cfn:submit", "Stack is already up to date");
      await hooks.submitted(stackName, spec, "cloudformation-finishing");
      return {
        status: "succeeded" as const,
        externalRef: stackName,
        resources: await finishAws(spec, cred, creds, stackName, region, log, hooks.landSource),
        names,
      };
    }
  }
  if (!res.ok) throw new Error(`CloudFormation rejected the deployment (${res.status}): ${text.slice(0, 600)}`);

  const stackId = xml("StackId", text) ?? stackName;
  await hooks.submitted(stackId, spec, "cloudformation-finishing");
  await log("cfn:submit", `Stack accepted: ${stackId}`);

  for (let i = 0; i < 18; i++) {
    await sleep(4000);
    const d = await call({ Action: "DescribeStacks", StackName: stackName });
    const dt = await bodyText(d);
    if (!d.ok) throw new Error(`CloudFormation status read failed (${d.status}): ${dt.slice(0, 500)}`);
    const status = xml("StackStatus", dt) ?? "UNKNOWN";
    await log("cfn:poll", `Stack status: ${status}`);
    if (TERMINAL_OK.includes(status)) {
      return {
        status: "succeeded" as const,
        externalRef: stackId,
        resources: await finishAws(spec, cred, creds, stackName, region, log, hooks.landSource),
        names,
      };
    }
    if (/FAILED|ROLLBACK_COMPLETE/.test(status)) {
      const reason = xml("StackStatusReason", dt) ?? status;
      throw new Error(`CloudFormation deployment ${status}: ${reason}`);
    }
  }
  await log("cfn:poll", "Still provisioning — use Refresh status to check again", { level: "warn" });
  return {
    status: "running" as const,
    mode: "cloudformation-provisioning",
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
  landSource: (spec: DeploySpec, cred: Cred) => Promise<void>,
  includeStack = true,
): Promise<Array<{ kind: string; id: string; status?: string }>> {
  const { verifyAwsObjects } = await import("@/lib/cloud/aws-verify.server");
  await landSource(spec, cred);
  await log("aws:verify", "Asking AWS which objects actually exist");
  const verified = await verifyAwsObjects(creds, {
    bucket: spec.bucket,
    workgroup: `${stackName}wg`,
    databases: Array.from(
      new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database, ...spec.steps.map((step) => step.target.database)].filter(Boolean) as string[]),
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
    ...(includeStack ? [{ kind: "cloudformation-stack", id: stackName, status: "created" }] : []),
    ...verified,
  ];

  if (verified.some((resource) => resource.status !== "created")) throw new Error(`AWS resources could not be verified: ${verified.filter((resource) => resource.status !== "created").map((resource) => `${resource.id}: ${resource.status}`).join(", ")}`);
  resources.push(...(await applyAthenaSteps(spec, cred, region, log)));
  const { executeWarehouseSql } = await import("@/lib/cloud/query.server");
  const { qualified } = await import("@/lib/pipelines/sql");
  for (const object of [spec.bronze, ...spec.steps.map((step) => step.target)]) {
    await executeWarehouseSql({ provider: "aws", credentials: cred, region, workBucket: spec.bucket, athenaWorkgroup: `${stackName}wg` }, `SELECT * FROM ${qualified("athena", object.database, object.table)} LIMIT 1`, { database: object.database });
  }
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

async function applyGcp(spec: DeploySpec, cred: Cred, log: Log, landSource: (spec: DeploySpec, cred: Cred) => Promise<void>, jobPrefix: string, checkpoint: (spec: DeploySpec) => Promise<void>) {
  const sa = gcpServiceAccount(cred);
  const projectId = spec.gcpProjectId || String(cred["projectId"] ?? "") || sa.project_id;
  if (!projectId) throw new Error("This Google Cloud provider is missing a project id.");
  spec.gcpProjectId = projectId;
  const location = normalizeGcpLocation(spec.region || String(cred["region"] ?? "US"));
  spec.region = location;
  await checkpoint(spec);
  const token = await gcpAccessToken(sa, "https://www.googleapis.com/auth/cloud-platform");
  const resources: Array<{ kind: string; id: string }> = [];

  await landSource(spec, { ...cred, projectId });
  resources.push({ kind: "gcs-bucket", id: spec.bucket });

  const datasets = Array.from(
    new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database, ...spec.steps.map((step) => step.target.database)].filter(Boolean) as string[]),
  );
  for (const ds of datasets) {
    await log("bq:dataset", `Ensuring BigQuery dataset ${projectId}.${ds}`);
    await ensureBigQueryDataset(token, projectId, ds, location);
    resources.push({ kind: "bigquery-dataset", id: `${projectId}.${ds}` });
  }

  resources.push({ kind: "bigquery-table", id: `${projectId}.${spec.bronze.database}.${spec.bronze.table}` });
  for (const [index, step] of spec.steps.entries()) {
    await log("bq:sql", `Applying ${step.layer} step ${step.name} → ${step.target.database}.${step.target.table}`);
    await submitBigQueryJob(token, projectId, location, { query: { query: step.sql, useLegacySql: false } }, `${jobPrefix}_step_${index}`);
    resources.push({ kind: "bigquery-table", id: `${projectId}.${step.target.database}.${step.target.table}` });
  }
  const { qualified } = await import("@/lib/pipelines/sql");
  for (const [index, object] of [spec.bronze, ...spec.steps.map((step) => step.target)].entries()) {
    await submitBigQueryJob(token, projectId, location, { query: { query: `SELECT * FROM ${qualified("bigquery", object.database, object.table)} LIMIT 1`, useLegacySql: false } }, `${jobPrefix}_probe_${index}`);
  }

  if (spec.scheduleCron) {
    await log("schedule", "Creating or updating the complete BigQuery scheduled pipeline.");
    const schedule = await ensureGcpSchedule(token, spec, sa.client_email);
    resources.push({ kind: "bigquery-schedule", id: schedule });
  }

  return { status: "succeeded" as const, externalRef: projectId, resources, names: { projectId, bucket: spec.bucket } };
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

  const existingAccount = (spec.azureAccount || String(cred["storageAccount"] ?? "")).trim();
  if (existingAccount && !/^[a-z0-9]{3,24}$/.test(existingAccount)) throw new Error("The saved Azure storage account name is invalid; use 3-24 lowercase letters and numbers.");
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
    throw new Error(`Cannot provision Synapse: no workspace name is available (${workspacePick.reason ?? "name taken"}).`);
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
  if (!auth) throw new Error("Synapse deployment requires a tenant ID, client ID and client secret.");
  const target = { ...auth, workspace };
  const out: Array<{ kind: string; id: string; status: string }> = [];

  await log("synapse:auth", `Signing in to Synapse workspace ${workspace}`);
  const token = await azureAccessToken(auth, "dev");
  await ensureServerlessLinkedService(target, token);
  out.push({ kind: "synapse-linked-service", id: "DeltaServerlessSql", status: "created" });

  const { synapseScriptsFor, synapsePipelineName, synapseTriggerName } = await import("@/lib/cloud/synapse-defs");
  const scripts = synapseScriptsFor(spec);
  if (scripts.length === 0) {
    await log("synapse:pipeline", "No transformation steps to deploy — only storage was provisioned", { level: "warn" });
    return out;
  }

  const pipelineName = synapsePipelineName(spec);
  await log("synapse:pipeline", `Creating Synapse pipeline ${pipelineName} with ${scripts.length} script step(s)`);
  await ensureScriptPipeline(target, token, pipelineName, scripts);
  out.push({ kind: "synapse-pipeline", id: pipelineName, status: "created" });

  await log("synapse:run", `Starting ${pipelineName} to create and read back the bronze/silver/gold views`);
  const run = await runPipelineAndWait(target, token, pipelineName);
  if (run.status !== "Succeeded") {
    throw new Error(
      `Synapse pipeline run ${run.runId} reported ${run.status}${run.message ? `: ${run.message}` : ""}. Dataset deployment is not verified; some resources or views may already exist.`,
    );
  }
  await log("synapse:run", `Pipeline run ${run.runId} succeeded in ${Math.round(run.durationMs / 1000)}s`);
  out.push({ kind: "synapse-pipeline-run", id: run.runId, status: "succeeded" });
  out.push({ kind: "synapse-bronze-view", id: `${spec.bronze.database}.${spec.bronze.table}`, status: "created" });
  for (const s of spec.steps) {
    out.push({ kind: `synapse-${s.layer}-view`, id: `${s.target.database}.${s.target.table}`, status: "created" });
  }

  if (spec.scheduleCron) {
    const triggerName = synapseTriggerName(spec);
    await log("synapse:trigger", `Creating schedule trigger ${triggerName} (${spec.scheduleCron})`);
    await ensureScheduleTrigger(target, token, triggerName, pipelineName, spec.scheduleCron);
    out.push({ kind: "synapse-trigger", id: triggerName, status: "started" });
  }
  return out;
}

async function applyAzure(spec: DeploySpec, cred: Cred, log: Log, pin: TenantPin, hooks: {
  submitted: (resourceId: string, spec: DeploySpec) => Promise<void>;
  landSource: (spec: DeploySpec, credentials: Cred) => Promise<void>;
}) {
  const container = spec.bucket || "bronze";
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
    spec.azureResourceGroup = resourceGroup;

    const seed = `${subscription}:${spec.projectName}`;
    const names = await resolveAzureNames(spec, cred, token, subscription, seed, log);
    const account = names.storageAccount;
    spec.azureAccount = account;
    spec.azureSynapseWorkspace = names.synapseWorkspace;
    const { armRequest, armList } = await import("@/lib/cloud/azure-http.server");
    const storage = await armRequest<{ location?: string; properties?: { isHnsEnabled?: boolean } }>(token, "GET", `/subscriptions/${subscription}/resourceGroups/${resourceGroup}/providers/Microsoft.Storage/storageAccounts/${account}`, { apiVersion: "2023-01-01" });
    if (storage.ok) {
      if (!storage.body?.properties?.isHnsEnabled) throw new Error(`Storage account ${account} is not ADLS Gen2. Enable HNS through Azure's migration workflow or use a new account; ARM cannot convert it during deployment.`);
      if (storage.body.location) spec.region = storage.body.location;
    } else if (storage.status !== 404) {
      throw new Error(`Cannot inspect storage account ${account}: ${storage.error?.message}`);
    }
    const name = deploymentName(spec);
    const template = buildArmTemplate(spec, names);
    const parameters = names.synapseWorkspace ? {
      sqlAdministratorLoginPassword: { value: String(cred["sqlAdminPassword"] ?? `D!${crypto.randomUUID()}a9`) },
    } : undefined;

    await log("arm:validate", `Asking Azure to validate ${name} before deploying`);
    const armCheck = await validateArmTemplate(target, name, template, parameters);
    if (!armCheck.ok) throw new Error(`Azure template validation failed, nothing was deployed: ${armCheck.message}`);
    await log("arm:validate", "Azure accepted the template");

    await log(
      "arm:submit",
      `Submitting ARM deployment ${name} to resource group ${resourceGroup} in subscription ${target.subscriptionName ?? subscription} (directory ${target.tenantId})`,
    );
    const { parseAzureError } = await import("@/lib/cloud/azure-model");
    const depPath = `/subscriptions/${subscription}/resourcegroups/${resourceGroup}/providers/Microsoft.Resources/deployments/${name}`;
    const API = "2021-04-01";
    await hooks.submitted(depPath, spec);

    const succeeded = async () => {
      const resources: Array<{ kind: string; id: string; status?: string }> = [
        { kind: "arm-deployment", id: name, status: "succeeded" },
        { kind: "storage-account", id: account, status: "created" },
        { kind: "blob-container", id: container, status: "created" },
        { kind: "blob-container", id: "silver", status: "created" },
        { kind: "blob-container", id: "gold", status: "created" },
      ];
      if (names.keyVault) resources.push({ kind: "key-vault", id: names.keyVault, status: "created" });
      if (names.synapseWorkspace) {
        await hooks.landSource(spec, cred);
        resources.push({ kind: "synapse-workspace", id: names.synapseWorkspace, status: "created" });
        resources.push(...(await applySynapseObjects(spec, cred, names.synapseWorkspace, log)));
      } else {
        await log(
          "synapse:skipped",
          "No Synapse workspace was created, so the silver and gold tables have NOT been built in Azure yet.",
          { level: "warn" },
        );
      }
      return { status: "succeeded" as const, externalRef: depPath, resources, mode: "arm", names };
    };

    // At most two submissions: the second only when the sole failures are
    // PrincipalNotFound (a freshly created managed identity still replicating).
    for (let submit = 1; submit <= 2; submit++) {
      const put = await armRequest(token, "PUT", depPath, {
        apiVersion: API,
        body: { properties: { mode: "Incremental", template, ...(parameters ? { parameters } : {}) } },
      });
      if (!put.ok) {
        throw new Error(
          `Azure rejected the deployment (${put.status} ${put.error?.code}): ${put.error?.message}${put.error?.fix ? ` — ${put.error.fix}` : ""}${put.correlationId ? ` [correlation ${put.correlationId}]` : ""}`,
        );
      }
      if (put.correlationId) await log("arm:submit", `Azure correlation id ${put.correlationId}`);

      let finalState = "";
      for (let i = 0; i < 18; i++) {
        await sleep(4000);
        const st = await armRequest<{ properties?: { provisioningState?: string; error?: unknown } }>(token, "GET", depPath, { apiVersion: API });
        if (!st.ok) throw new Error(`Reading deployment status failed (${st.status}): ${st.error?.message}`);
        const state = st.body?.properties?.provisioningState ?? "Unknown";
        await log("arm:poll", `Deployment state: ${state}`);
        if (state === "Succeeded") return succeeded();
        if (state === "Failed" || state === "Canceled") {
          finalState = state;
          break;
        }
      }
      if (!finalState) break;

      // Read each failed operation for the specific provider error code.
      const ops = await armList<{ properties?: { provisioningState?: string; statusMessage?: unknown; targetResource?: { resourceType?: string; resourceName?: string } } }>(
        token,
        `${depPath}/operations`,
        API,
      );
      const failures = (ops.body?.value ?? [])
        .filter((o) => o.properties?.provisioningState === "Failed")
        .map((o) => ({ ...parseAzureError(o.properties?.statusMessage), target: `${o.properties?.targetResource?.resourceType ?? ""}/${o.properties?.targetResource?.resourceName ?? ""}` }));
      for (const f of failures) await log("arm:operation", `${f.target}: ${f.code} — ${f.message}${f.fix ? ` (${f.fix})` : ""}`, { level: "error" });

      if (failures.length > 0 && failures.every((f) => f.code === "RoleAssignmentExists")) {
        throw new Error("ARM failed because a role assignment already exists. Verify the existing assignment's identity and scope before redeploying; downstream resources may not have been created.");
      }
      const retryable = failures.length > 0 && failures.every((f) => f.code === "PrincipalNotFound" || f.code === "RoleAssignmentExists");
      if (retryable && submit === 1) {
        await log("arm:retry", "A new managed identity was still replicating; waiting 30s and redeploying once.", { level: "warn" });
        await sleep(30_000);
        continue;
      }
      const summary = failures.map((f) => `${f.target}: ${f.code}${f.fix ? ` — ${f.fix}` : ""}`).join("; ");
      throw new Error(`Azure deployment ${finalState}: ${summary || "see the Azure activity log"}`);
    }
    await log("arm:poll", "Still provisioning — use Refresh status to check again", { level: "warn" });
    return { status: "running" as const, externalRef: depPath, resources: [{ kind: "arm-deployment", id: name }], mode: "arm-provisioning", names };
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
  if (!res.ok && !(res.status === 409 && res.headers.get("x-ms-error-code") === "ContainerAlreadyExists")) {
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

async function landDeploymentSource(args: { sb: Client; pipelineId?: string | null; loadRunId?: string | null; deploymentId?: string }, spec: DeploySpec, cred: Cred, log: Log) {
  let datasetId: string | null = null;
  if (args.pipelineId) {
    const { data: pipeline } = await args.sb.from("pipelines").select("dataset_id").eq("id", args.pipelineId).maybeSingle();
    datasetId = pipeline?.dataset_id ?? null;
  } else if (args.loadRunId) {
    const { data: run } = await args.sb.from("load_runs").select("dataset_id").eq("id", args.loadRunId).maybeSingle();
    datasetId = run?.dataset_id ?? null;
  }
  if (!datasetId) throw new Error("This deployment has no source dataset to land.");
  const { data: dataset } = await args.sb.from("datasets").select("storage_path").eq("id", datasetId).maybeSingle();
  if (!dataset?.storage_path) throw new Error("The deployment's uploaded source file is missing.");
  const source = await readDatasetFile(args.sb, dataset.storage_path);
  const { runAzureLoad } = await import("@/lib/cloud/azure.server");
  const { runAwsLoad } = await import("@/lib/cloud/aws.server");
  const { runGcpLoad } = await import("@/lib/cloud/gcp.server");
  const credentials: Cred = { ...cred };
  if (spec.provider === "azure") {
    credentials.storageAccount = spec.azureAccount;
    if (spec.azureAccount !== cred.storageAccount) delete credentials.storageAccountKey;
  }
  if (spec.provider === "gcp" && spec.gcpProjectId) credentials.projectId = spec.gcpProjectId;
  const load = spec.provider === "aws" ? runAwsLoad : spec.provider === "gcp" ? runGcpLoad : runAzureLoad;
  await load({
    idempotencyKey: args.deploymentId,
    credentials,
    target: { bucket: spec.bucket, prefix: spec.prefix, database: spec.bronze.database, table: spec.bronze.table, region: spec.region },
    file: { ...source, contentType: "text/csv" },
    columns: spec.columns.map((column) => ({ ...column, type: spec.provider === "azure" && column.type === "date" ? "string" : column.type })),
    log,
  });
}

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
  assertResourceNames(cred, CLOUD_RESOURCE_FIELDS);
  assertDeployResourceNames(spec);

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
        ? await applyAws(spec, cred, log, {
          landSource: (resolvedSpec, credentials) => landDeploymentSource(args, resolvedSpec, credentials, log),
          submitted: async (id, resolvedSpec, pendingMode) => {
            await args.sb.from("cloud_deployments").update({ external_ref: id, mode: pendingMode, validation: { ...validation, awsSpec: resolvedSpec, awsFinalizationStartedAt: new Date().toISOString() } as never }).eq("id", dep.id);
          },
        })
        : spec.provider === "gcp"
          ? await applyGcp(spec, cred, log, (resolvedSpec, credentials) => landDeploymentSource({ ...args, deploymentId: dep.id }, resolvedSpec, credentials, log), `delta_${dep.id.replace(/-/g, "")}`, async (resolvedSpec) => {
            await args.sb.from("cloud_deployments").update({ mode: "native-finishing", external_ref: resolvedSpec.gcpProjectId, validation: { ...validation, gcpSpec: resolvedSpec, gcpFinalizationStartedAt: new Date().toISOString() } as never }).eq("id", dep.id);
          })
          : await applyAzure(spec, cred, log, pin, {
            submitted: async (resourceId, resolvedSpec) => {
              await args.sb.from("cloud_deployments").update({ external_ref: resourceId, mode: "arm-finishing", validation: { ...validation, azureSpec: resolvedSpec, azureFinalizationStartedAt: new Date().toISOString() } as never }).eq("id", dep.id);
            },
            landSource: (resolvedSpec, credentials) => landDeploymentSource(args, resolvedSpec, credentials, log),
          });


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
    if (spec.provider === "gcp" && err instanceof BigQueryJobPending) {
      await log("bq:pending", message, { level: "warn", detail: err.reference });
      await args.sb.from("cloud_deployments").update({ status: "running", mode: "native-provisioning", error: message, needs_fix: false, finished_at: null }).eq("id", dep.id);
      return { deploymentId: dep.id, status: "running", mode: "native-provisioning", provider: "gcp", externalRef: spec.gcpProjectId ?? null, resources: [], error: null };
    }
    await log("failed", message, { level: "error" });
    await args.sb
      .from("cloud_deployments")
      .update({ status: "failed", mode: spec.provider === "azure" ? "arm-failed" : spec.provider === "aws" ? "aws-failed" : "gcp-failed", error: message, needs_fix: true, finished_at: new Date().toISOString() })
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

/**
 * Re-checks a deployment against the provider: the resources must read back as
 * present before it is called succeeded, and the one-hour window applies.
 */
export async function refreshDeploymentStatus(args: {
  sb: Client;
  userId: string;
  workspaceId: string;
  deploymentId: string;
}) {
  const { data: dep } = await args.sb.from("cloud_deployments")
    .select("id, workspace_id, provider, mode, status, connection_id, external_ref, validation, pipeline_id, load_run_id, last_checked_at")
    .eq("id", args.deploymentId).maybeSingle();
  if (!dep || dep.workspace_id !== args.workspaceId) throw new Error("Deployment not found in this workspace.");
  const gcpCheckpoint = dep.validation as unknown as { gcpSpec?: DeploySpec; gcpFinalizationStartedAt?: string } | null;
  if (dep.provider === "gcp" && dep.connection_id && dep.status === "running" && (dep.mode === "native-provisioning" || (dep.mode === "native-finishing" && azureFinalizationLeaseExpired(gcpCheckpoint?.gcpFinalizationStartedAt)))) {
    let claim = args.sb.from("cloud_deployments").update({ mode: "native-finishing", validation: { ...(dep.validation as Record<string, unknown>), gcpFinalizationStartedAt: new Date().toISOString() } as never }).eq("id", dep.id).eq("mode", dep.mode).eq("status", "running");
    if (gcpCheckpoint?.gcpFinalizationStartedAt) claim = claim.eq("validation->>gcpFinalizationStartedAt", gcpCheckpoint.gcpFinalizationStartedAt);
    const { data: claimed } = await claim.select("id").maybeSingle();
    if (claimed) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const log: Log = async (step, message, opts) => {
        await supabaseAdmin.from("cloud_deployment_events").insert({ deployment_id: dep.id, workspace_id: args.workspaceId, step, message, level: opts?.level ?? "info", detail: (opts?.detail ?? null) as never });
      };
      try {
        const spec = gcpCheckpoint?.gcpSpec;
        if (!spec || spec.provider !== "gcp" || spec.gcpProjectId !== dep.external_ref) throw new Error("The Google Cloud checkpoint is missing or has a different project. Redeploy to resume.");
        const { loadCredentials } = await import("@/lib/crypto/credentials.server");
        const cred = await loadCredentials(dep.connection_id, { workspaceId: args.workspaceId, userId: args.userId });
        if (!cred) throw new Error("Google Cloud credentials are missing.");
        await log("gcp:resume", "Resuming the deployment with the same BigQuery job IDs.");
        const result = await applyGcp(spec, cred, log, (resolvedSpec, credentials) => landDeploymentSource({ sb: args.sb, pipelineId: dep.pipeline_id, loadRunId: dep.load_run_id, deploymentId: dep.id }, resolvedSpec, credentials, log), `delta_${dep.id.replace(/-/g, "")}`, async () => {});
        await args.sb.from("cloud_deployments").update({ mode: "native", resources: result.resources as never, error: null }).eq("id", dep.id);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Google Cloud finalization failed";
        if (error instanceof BigQueryJobPending) {
          await log("gcp:resume", message, { level: "warn" });
          await args.sb.from("cloud_deployments").update({ mode: "native-provisioning", status: "running", error: message, needs_fix: false, finished_at: null }).eq("id", dep.id);
        } else {
        await log("gcp:resume", message, { level: "error" });
        await args.sb.from("cloud_deployments").update({ mode: "gcp-failed", status: "failed", error: message, needs_fix: true, finished_at: new Date().toISOString() }).eq("id", dep.id);
        }
      }
    }
  }
  const awsCheckpoint = dep.validation as unknown as { awsSpec?: DeploySpec; awsFinalizationStartedAt?: string } | null;
  const awsStale = ["cloudformation-finishing", "aws-native-finishing"].includes(dep.mode) && azureFinalizationLeaseExpired(awsCheckpoint?.awsFinalizationStartedAt);
  if (dep.provider === "aws" && dep.connection_id && dep.status === "running" && (dep.mode === "cloudformation-provisioning" || awsStale)) {
    const { inspectDeployment } = await import("@/lib/deploy/describe.server");
    const live = await inspectDeployment(args);
    if (dep.mode === "aws-native-finishing" || TERMINAL_OK.includes(live.providerStatus)) {
      const native = dep.mode === "aws-native-finishing";
      let claim = args.sb.from("cloud_deployments").update({ mode: native ? "aws-native-finishing" : "cloudformation-finishing", validation: { ...(dep.validation as Record<string, unknown>), awsFinalizationStartedAt: new Date().toISOString() } as never }).eq("id", dep.id).eq("mode", dep.mode).eq("status", "running");
      if (awsStale && awsCheckpoint?.awsFinalizationStartedAt) claim = claim.eq("validation->>awsFinalizationStartedAt", awsCheckpoint.awsFinalizationStartedAt);
      const { data: claimed } = await claim.select("id").maybeSingle();
      if (claimed) {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const log: Log = async (step, message, opts) => {
          await supabaseAdmin.from("cloud_deployment_events").insert({ deployment_id: dep.id, workspace_id: args.workspaceId, step, message, level: opts?.level ?? "info", detail: (opts?.detail ?? null) as never });
        };
        try {
          const spec = awsCheckpoint?.awsSpec;
          if (!spec || spec.provider !== "aws") throw new Error("The AWS deployment checkpoint is missing. Redeploy to resume dataset setup.");
          const { loadCredentials } = await import("@/lib/crypto/credentials.server");
          const cred = await loadCredentials(dep.connection_id, { workspaceId: args.workspaceId, userId: args.userId });
          if (!cred) throw new Error("AWS credentials are missing.");
          const stackName = deploymentName(spec);
          if (!native && dep.external_ref !== stackName && !dep.external_ref?.includes(`:stack/${stackName}/`)) throw new Error("The AWS checkpoint does not match its CloudFormation stack.");
          await log("aws:resume", "Resuming source landing and Athena transformations after CloudFormation completed.");
          const resources = await finishAws(spec, cred, awsCreds(cred, spec.region), stackName, spec.region, log, (resolvedSpec, credentials) => landDeploymentSource({ sb: args.sb, pipelineId: dep.pipeline_id, loadRunId: dep.load_run_id }, resolvedSpec, credentials, log), !native);
          await args.sb.from("cloud_deployments").update({ mode: native ? "aws-native" : "cloudformation", resources: resources as never, error: null }).eq("id", dep.id);
        } catch (error) {
          const message = error instanceof Error ? error.message : "AWS finalization failed";
          await log("aws:resume", message, { level: "error" });
          await args.sb.from("cloud_deployments").update({ mode: "aws-failed", status: "failed", error: message, needs_fix: true, finished_at: new Date().toISOString() }).eq("id", dep.id);
        }
      }
    }
  }
  const checkpoint = dep.validation as unknown as { azureSpec?: DeploySpec; azureFinalizationStartedAt?: string } | null;
  const stale = dep.mode === "arm-finishing" && azureFinalizationLeaseExpired(checkpoint?.azureFinalizationStartedAt);
  if (dep.provider === "azure" && dep.connection_id && dep.status === "running" && (dep.mode === "arm-provisioning" || stale)) {
    const { inspectDeployment } = await import("@/lib/deploy/describe.server");
    const live = await inspectDeployment(args);
    if (live.providerStatus === "Succeeded") {
      let claim = args.sb.from("cloud_deployments").update({ mode: "arm-finishing", validation: { ...(dep.validation as Record<string, unknown>), azureFinalizationStartedAt: new Date().toISOString() } as never }).eq("id", dep.id).eq("mode", dep.mode);
      if (stale && checkpoint?.azureFinalizationStartedAt) claim = claim.eq("validation->>azureFinalizationStartedAt", checkpoint.azureFinalizationStartedAt);
      const { data: claimed } = await claim.select("id").maybeSingle();
      if (claimed) {
        const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
        const log: Log = async (step, message, opts) => {
          await supabaseAdmin.from("cloud_deployment_events").insert({ deployment_id: dep.id, workspace_id: args.workspaceId, step, message, level: opts?.level ?? "info", detail: (opts?.detail ?? null) as never });
        };
        try {
          const spec = checkpoint?.azureSpec;
          if (!spec?.azureSynapseWorkspace || !spec.azureAccount) throw new Error("The Azure deployment checkpoint is missing. Redeploy to resume dataset setup.");
          const { loadCredentials } = await import("@/lib/crypto/credentials.server");
          const cred = await loadCredentials(dep.connection_id, { workspaceId: args.workspaceId, userId: args.userId });
          if (!cred) throw new Error("Azure credentials are missing.");
          const { data: conn } = await args.sb.from("cloud_connections").select("tenant_id, subscription_id").eq("id", dep.connection_id).maybeSingle();
          const { resolveAzureTarget } = await import("@/lib/cloud/azure-target.server");
          const target = await resolveAzureTarget({ cred, pin: { tenantId: conn?.tenant_id ?? null, subscriptionId: conn?.subscription_id ?? null }, resourceGroup: spec.azureResourceGroup ?? undefined, log });
          if (!dep.external_ref?.toLowerCase().startsWith(`/subscriptions/${target.subscriptionId.toLowerCase()}/resourcegroups/${target.resourceGroup.toLowerCase()}/`)) throw new Error("The deployment checkpoint does not match the pinned Azure target.");
          await log("azure:resume", "ARM completed; resuming dataset landing and Synapse execution.");
          await landDeploymentSource({ sb: args.sb, pipelineId: dep.pipeline_id, loadRunId: dep.load_run_id }, spec, cred, log);
          const resources = await applySynapseObjects(spec, cred, spec.azureSynapseWorkspace, log);
          await args.sb.from("cloud_deployments").update({ mode: "arm", resources: resources as never, error: null }).eq("id", dep.id);
        } catch (error) {
          const message = error instanceof Error ? error.message : "Azure finalization failed";
          await log("azure:resume", message, { level: "error" });
          await args.sb.from("cloud_deployments").update({ mode: "arm-failed", status: "failed", error: message, needs_fix: true, finished_at: new Date().toISOString() }).eq("id", dep.id);
        }
      }
    }
  }
  const { verifyDeployment } = await import("@/lib/deploy/verify.server");
  const v = await verifyDeployment(args);
  return {
    status: v.status,
    error: v.status === "failed" ? v.reason : null,
    verified: v.verified,
    needsFix: v.needsFix,
    reason: v.reason,
    remainingMs: v.remainingMs,
    pending: v.pending,
    missing: v.missing,
    ...(v.unavailable ? { unavailable: v.unavailable } : {}),
  };
}
