/**
 * Azure Synapse Analytics: the engine Delta really runs medallion steps on.
 *
 * The serverless SQL endpoint speaks TDS, which the edge runtime cannot open, so
 * Delta drives Synapse through its REST APIs instead: it creates a linked service
 * to the built-in serverless SQL endpoint, a pipeline whose Script activities hold
 * the generated SQL, then starts that pipeline run and follows it to completion.
 * Everything reported back comes from Azure's own response.
 */

import {
  SERVERLESS_LINKED_SERVICE,
  linkedServiceDef,
  pipelineDef,
  triggerDef,
  type SynapseScript,
} from "./synapse-defs";

const DEV_SCOPE = "https://dev.azuresynapse.net/.default";
const MGMT_SCOPE = "https://management.azure.com/.default";

export type SynapseAuth = {
  tenantId: string;
  clientId: string;
  clientSecret: string;
  subscriptionId?: string;
  resourceGroup?: string;
};

export type SynapseTarget = SynapseAuth & {
  /** Synapse workspace name (not the full host) */
  workspace: string;
};

export type SynapseRun = {
  runId: string;
  status: string;
  message: string | null;
  durationMs: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function bodyText(res: Response) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

export function synapseAuthFrom(cred: Record<string, unknown>): SynapseAuth | null {
  const tenantId = String(cred["tenantId"] ?? "");
  const clientId = String(cred["clientId"] ?? "");
  const clientSecret = String(cred["clientSecret"] ?? "");
  if (!tenantId || !clientId || !clientSecret) return null;
  return {
    tenantId,
    clientId,
    clientSecret,
    subscriptionId: cred["subscriptionId"] ? String(cred["subscriptionId"]) : undefined,
    resourceGroup: cred["resourceGroup"] ? String(cred["resourceGroup"]) : undefined,
  };
}

export async function azureAccessToken(auth: SynapseAuth, scope: "dev" | "management"): Promise<string> {
  const res = await fetch(`https://login.microsoftonline.com/${auth.tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: auth.clientId,
      client_secret: auth.clientSecret,
      scope: scope === "dev" ? DEV_SCOPE : MGMT_SCOPE,
    }),
  });
  if (!res.ok) {
    throw new Error(
      `Azure sign-in failed (${res.status}). Check the app registration's tenant, client id and secret: ${(
        await bodyText(res)
      ).slice(0, 300)}`,
    );
  }
  return (await res.json() as { access_token: string }).access_token;
}

function devHost(workspace: string) {
  return `https://${workspace}.dev.azuresynapse.net`;
}

async function devCall(
  target: SynapseTarget,
  token: string,
  method: string,
  path: string,
  body?: unknown,
  apiVersion = "2020-12-01",
) {
  const url = `${devHost(target.workspace)}${path}${path.includes("?") ? "&" : "?"}api-version=${apiVersion}`;
  const res = await fetch(url, {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await bodyText(res);
  if (!res.ok) {
    throw new Error(`Synapse ${method} ${path} failed (${res.status}): ${text.slice(0, 500)}`);
  }
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

export { SERVERLESS_LINKED_SERVICE };
export type { SynapseScript };

/** Linked service pointing at the workspace's built-in serverless SQL endpoint, authenticated as the workspace identity. */
export async function ensureServerlessLinkedService(target: SynapseTarget, token: string, database = "master") {
  await devCall(target, token, "PUT", `/linkedservices/${SERVERLESS_LINKED_SERVICE}`, linkedServiceDef(target.workspace, database));
  return SERVERLESS_LINKED_SERVICE;
}

/** Creates (or replaces) a pipeline whose Script activities run the given SQL in order. */
export async function ensureScriptPipeline(
  target: SynapseTarget,
  token: string,
  pipelineName: string,
  scripts: SynapseScript[],
) {
  await devCall(target, token, "PUT", `/pipelines/${pipelineName}`, pipelineDef(pipelineName, scripts));
  return pipelineName;
}

/** Starts a pipeline and follows the run until Azure reports a terminal state. */
export async function runPipelineAndWait(
  target: SynapseTarget,
  token: string,
  pipelineName: string,
  maxWaitMs = 8 * 60 * 1000,
): Promise<SynapseRun> {
  const started = Date.now();
  const created = (await devCall(target, token, "POST", `/pipelines/${pipelineName}/createRun`, {})) as {
    runId?: string;
  };
  const runId = String(created.runId ?? "");
  if (!runId) throw new Error("Synapse accepted the request but did not return a run id.");

  let status = "Queued";
  let message: string | null = null;
  while (Date.now() - started < maxWaitMs) {
    await sleep(6000);
    const info = (await devCall(target, token, "GET", `/pipelineruns/${runId}`)) as {
      status?: string;
      message?: string;
    };
    status = String(info.status ?? "Unknown");
    message = info.message ? String(info.message) : null;
    if (["Succeeded", "Failed", "Cancelled", "Canceled"].includes(status)) break;
  }
  if (["Failed", "Cancelled", "Canceled"].includes(status)) {
    const activities = await devCall(target, token, "POST", `/pipelineruns/${runId}/queryActivityruns`, {
      lastUpdatedAfter: new Date(started - 60_000).toISOString(),
      lastUpdatedBefore: new Date(Date.now() + 60_000).toISOString(),
    }) as { value?: Array<{ activityName?: string; error?: { message?: string } }> };
    const errors = (activities.value ?? []).filter((activity) => activity.error?.message).map((activity) => `${activity.activityName ?? "activity"}: ${activity.error!.message}`);
    if (errors.length) message = errors.join(" | ").slice(0, 1500);
  }
  return { runId, status, message, durationMs: Date.now() - started };
}

/** Schedule trigger for the pipeline, created and started so Azure owns the schedule. */
export async function ensureScheduleTrigger(
  target: SynapseTarget,
  token: string,
  triggerName: string,
  pipelineName: string,
  cron: string,
) {
  const definition = triggerDef(triggerName, pipelineName, cron);
  const path = `/triggers/${triggerName}`;
  const existing = await fetch(`${devHost(target.workspace)}${path}?api-version=2020-12-01`, { headers: { authorization: `Bearer ${token}` } });
  if (!existing.ok && existing.status !== 404) throw new Error(`Reading Synapse trigger ${triggerName} failed (${existing.status}): ${(await bodyText(existing)).slice(0, 500)}`);
  const waitForState = async (expected: string) => {
    for (let attempt = 0; attempt < 30; attempt++) {
      const trigger = await devCall(target, token, "GET", path) as { properties?: { runtimeState?: string } };
      if (trigger.properties?.runtimeState === expected) return;
      await sleep(2000);
    }
    throw new Error(`Synapse trigger ${triggerName} did not reach ${expected} within one minute.`);
  };
  if (existing.ok) {
    const trigger = await existing.json() as { properties?: { runtimeState?: string } };
    if (trigger.properties?.runtimeState !== "Stopped") {
      await devCall(target, token, "POST", `${path}/stop`, undefined);
      await waitForState("Stopped");
    }
  }
  await devCall(target, token, "PUT", path, definition);
  await devCall(target, token, "POST", `/triggers/${triggerName}/start`, undefined);
  await waitForState("Started");
  return triggerName;
}

/** Reads the workspace back from Azure so Delta only reports objects that exist. */
export async function describeWorkspace(auth: SynapseAuth, mgmtToken: string, workspace: string) {
  if (!auth.subscriptionId || !auth.resourceGroup) return null;
  const url = `https://management.azure.com/subscriptions/${auth.subscriptionId}/resourceGroups/${auth.resourceGroup}/providers/Microsoft.Synapse/workspaces/${workspace}?api-version=2021-06-01`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${mgmtToken}` } });
  if (!res.ok) return null;
  const json = (await res.json()) as {
    name?: string;
    properties?: { provisioningState?: string; connectivityEndpoints?: Record<string, string> };
    identity?: { principalId?: string };
  };
  return {
    name: json.name ?? workspace,
    provisioningState: json.properties?.provisioningState ?? "Unknown",
    serverlessEndpoint: json.properties?.connectivityEndpoints?.["sqlOnDemand"] ?? null,
    principalId: json.identity?.principalId ?? null,
  };
}

/** Lists the Delta pipelines that actually exist in the workspace. */
export async function listSynapsePipelines(target: SynapseTarget, token: string) {
  const res = (await devCall(target, token, "GET", "/pipelines")) as { value?: Array<{ name?: string }> };
  return (res.value ?? []).map((p) => String(p.name ?? "")).filter(Boolean);
}

/** Every Synapse workspace the signed-in app can see in the subscription. */
export async function listWorkspaces(auth: SynapseAuth, mgmtToken: string): Promise<string[]> {
  if (!auth.subscriptionId) throw new Error("This Azure account has no subscription ID saved.");
  const names: string[] = [];
  let url: string | null = `https://management.azure.com/subscriptions/${auth.subscriptionId}/providers/Microsoft.Synapse/workspaces?api-version=2021-06-01`;
  while (url) {
    const res: Response = await fetch(url, { headers: { authorization: `Bearer ${mgmtToken}` } });
    if (!res.ok) throw new Error(`Listing Synapse workspaces failed (${res.status}): ${(await bodyText(res)).slice(0, 300)}`);
    const json = (await res.json()) as { value?: Array<{ name?: string }>; nextLink?: string };
    for (const w of json.value ?? []) if (w.name) names.push(w.name);
    url = json.nextLink ?? null;
  }
  return names;
}

const SCAN_PIPELINE = "delta_catalog_scan";

/**
 * Runs one read-only query on the serverless SQL endpoint through a Script activity
 * and returns its rows (the edge runtime cannot open a SQL connection directly).
 */
export async function runScriptQuery(target: SynapseTarget, token: string, sql: string): Promise<Record<string, unknown>[]> {
  await ensureServerlessLinkedService(target, token);
  await ensureScriptPipeline(target, token, SCAN_PIPELINE, [{ name: "scan", sql }]);
  const before = new Date(Date.now() - 60_000).toISOString();
  const run = await runPipelineAndWait(target, token, SCAN_PIPELINE, 5 * 60 * 1000);
  const acts = (await devCall(target, token, "POST", `/pipelineruns/${run.runId}/queryActivityruns`, {
    lastUpdatedAfter: before,
    lastUpdatedBefore: new Date(Date.now() + 60_000).toISOString(),
  })) as { value?: Array<{ status?: string; output?: { resultSets?: Array<{ rows?: Record<string, unknown>[] }> }; error?: { message?: string } }> };
  const act = acts.value?.[0];
  if (run.status !== "Succeeded") {
    throw new Error(`Synapse catalog scan ${run.status}: ${act?.error?.message || run.message || "no details from Azure"}`);
  }
  return (act?.output?.resultSets ?? []).flatMap((r) => r.rows ?? []);
}
