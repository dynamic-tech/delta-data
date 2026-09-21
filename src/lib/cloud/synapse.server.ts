/**
 * Azure Synapse Analytics: the engine Delta really runs medallion steps on.
 *
 * The serverless SQL endpoint speaks TDS, which the edge runtime cannot open, so
 * Delta drives Synapse through its REST APIs instead: it creates a linked service
 * to the built-in serverless SQL endpoint, a pipeline whose Script activities hold
 * the generated SQL, then starts that pipeline run and follows it to completion.
 * Everything reported back comes from Azure's own response.
 */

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

export const SERVERLESS_LINKED_SERVICE = "DeltaServerlessSql";

/** Linked service pointing at the workspace's built-in serverless SQL endpoint, authenticated as the workspace identity. */
export async function ensureServerlessLinkedService(target: SynapseTarget, token: string, database = "master") {
  await devCall(target, token, "PUT", `/linkedservices/${SERVERLESS_LINKED_SERVICE}`, {
    name: SERVERLESS_LINKED_SERVICE,
    properties: {
      type: "AzureSqlDatabase",
      typeProperties: {
        connectionString: `Server=tcp:${target.workspace}-ondemand.sql.azuresynapse.net,1433;Database=${database};Encrypt=True;TrustServerCertificate=False;Connection Timeout=60;`,
      },
      connectVia: { referenceName: "AutoResolveIntegrationRuntime", type: "IntegrationRuntimeReference" },
      authenticationType: "SystemAssignedManagedIdentity",
    },
  });
  return SERVERLESS_LINKED_SERVICE;
}

export type SynapseScript = { name: string; sql: string };

/** Creates (or replaces) a pipeline whose Script activities run the given SQL in order. */
export async function ensureScriptPipeline(
  target: SynapseTarget,
  token: string,
  pipelineName: string,
  scripts: SynapseScript[],
) {
  const activities = scripts.map((s, i) => ({
    name: s.name.slice(0, 55) || `step_${i + 1}`,
    type: "Script",
    ...(i > 0
      ? {
          dependsOn: [
            { activity: scripts[i - 1]!.name.slice(0, 55) || `step_${i}`, dependencyConditions: ["Succeeded"] },
          ],
        }
      : {}),
    linkedServiceName: { referenceName: SERVERLESS_LINKED_SERVICE, type: "LinkedServiceReference" },
    policy: { timeout: "0.02:00:00", retry: 1, retryIntervalInSeconds: 30 },
    typeProperties: {
      scripts: [{ type: "Query", text: s.sql }],
      scriptBlockExecutionTimeout: "02:00:00",
    },
  }));

  await devCall(target, token, "PUT", `/pipelines/${pipelineName}`, {
    name: pipelineName,
    properties: {
      description: "Managed by Delta — medallion transformation steps",
      activities,
      annotations: ["delta"],
    },
  });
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
    if (["Succeeded", "Failed", "Cancelled", "Cancelling"].includes(status)) break;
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
  const [minute, hour, dom, , dow] = cron.trim().split(/\s+/);
  const everyDay = dom === "*" && dow === "*";
  const recurrence: Record<string, unknown> = {
    frequency: everyDay ? "Day" : "Week",
    interval: 1,
    timeZone: "UTC",
    schedule: {
      minutes: [Number(minute) || 0],
      hours: [Number(hour) || 0],
      ...(everyDay ? {} : { weekDays: weekDaysFrom(dow ?? "*") }),
    },
  };
  await devCall(target, token, "PUT", `/triggers/${triggerName}`, {
    name: triggerName,
    properties: {
      type: "ScheduleTrigger",
      typeProperties: { recurrence },
      pipelines: [{ pipelineReference: { referenceName: pipelineName, type: "PipelineReference" }, parameters: {} }],
    },
  });
  await devCall(target, token, "POST", `/triggers/${triggerName}/start`, undefined);
  return triggerName;
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function weekDaysFrom(dow: string): string[] {
  if (dow === "*" || dow === "?") return DAYS;
  return dow
    .split(",")
    .map((d) => DAYS[Number(d) % 7])
    .filter((d): d is string => Boolean(d));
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
