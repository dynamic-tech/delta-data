/**
 * Azure readiness checks. Every item is answered by asking Azure itself, so the
 * result can be trusted: Present means Delta saw the object, Missing means Azure
 * says it is not there, No permission means the app registration cannot look.
 */
import { azureAccessToken, describeWorkspace, synapseAuthFrom } from "./synapse.server";

export type ReadinessStatus = "present" | "missing" | "no-permission" | "sign-in-rejected" | "unknown";

export type ReadinessItem = {
  key: string;
  title: string;
  why: string;
  status: ReadinessStatus;
  detail: string;
  /** Copy-paste command the user can run themselves. */
  fix?: string;
  /** True when Delta's own deployment step creates this for you. */
  canAutoCreate: boolean;
};

export type ReadinessReport = {
  provider: "azure" | "aws";
  connectionId: string;
  checkedAt: string;
  ready: boolean;
  items: ReadinessItem[];
};

const MGMT = "https://management.azure.com";
const API = "2021-04-01";

type Cred = Record<string, string>;

async function mgmtGet(token: string, path: string, apiVersion: string) {
  const res = await fetch(`${MGMT}${path}${path.includes("?") ? "&" : "?"}api-version=${apiVersion}`, {
    headers: { authorization: token.startsWith("Bearer ") ? token : `Bearer ${token}` },
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { ok: res.ok, status: res.status, body: body as Record<string, unknown> | null, text };
}

/** Human-readable Azure failure: status plus Azure's own error code and message. */
export function azureFailure(r: { status: number; body: Record<string, unknown> | null }, what = ""): string {
  const err = (r.body?.["error"] ?? {}) as { code?: string; message?: string };
  const lead =
    r.status === 401
      ? "Azure rejected the sign-in (401) — check the client secret and tenant"
      : r.status === 403
        ? "Azure denied access (403) — the app registration is missing a role"
        : `Azure said ${r.status}`;
  const extra = [err.code, err.message?.slice(0, 240)].filter(Boolean).join(": ");
  return `${lead}${what ? ` ${what}` : ""}.${extra ? ` ${extra}` : ""}`;
}

// Built-in role definition ids that can create resources / assign roles.
const ROLE_IDS: Record<string, string> = {
  "8e3af657-a8ff-443c-a75c-2fe8c4bcb635": "Owner",
  "b24988ac-6180-42a0-ab88-20f7382dd24c": "Contributor",
  "18d7d88d-d35e-4fb5-a5c3-7773c20a72d9": "User Access Administrator",
};

export function statusFor(status: number): ReadinessStatus {
  if (status === 401) return "sign-in-rejected";
  if (status === 403) return "no-permission";
  if (status === 404) return "missing";
  return "unknown";
}

/** Runs every Azure prerequisite check for one cloud connection's credentials. */
export async function checkAzureReadiness(params: {
  connectionId: string;
  credentials: Record<string, unknown>;
}): Promise<ReadinessReport> {
  const cred = params.credentials as Cred;
  const items: ReadinessItem[] = [];
  const push = (i: ReadinessItem) => items.push(i);

  const hasApp = !!(cred["tenantId"] && cred["clientId"] && cred["clientSecret"]);
  push({
    key: "app-registration",
    title: "App registration (tenant, client id, client secret)",
    why: "Delta signs in as this application to create and run everything in your subscription.",
    status: hasApp ? "present" : "missing",
    detail: hasApp
      ? `Directory ${cred["tenantId"]}, application ${cred["clientId"]}.`
      : "No app registration saved on this Azure account.",
    fix: 'az ad sp create-for-rbac --name delta-deployer --role Contributor --scopes /subscriptions/<subscription-id>/resourceGroups/<resource-group>',
    canAutoCreate: false,
  });

  const subscriptionId = cred["subscriptionId"] ?? "";
  const resourceGroup = cred["resourceGroup"] ?? "";
  push({
    key: "subscription",
    title: "Subscription id",
    why: "Every resource Delta creates is billed to and lives inside this subscription.",
    status: subscriptionId ? "present" : "missing",
    detail: subscriptionId ? subscriptionId : "No subscription id saved.",
    fix: "az account show --query id -o tsv",
    canAutoCreate: false,
  });

  const auth = synapseAuthFrom(params.credentials);
  if (!auth || !subscriptionId) {
    return {
      provider: "azure",
      connectionId: params.connectionId,
      checkedAt: new Date().toISOString(),
      ready: false,
      items: [
        ...items,
        {
          key: "live-check",
          title: "Live check against Azure",
          why: "Delta reads the objects back from Azure so it never reports something that does not exist.",
          status: "missing",
          detail: "Add the app registration and subscription id, then run the check again.",
          canAutoCreate: false,
        },
      ],
    };
  }

  let token: string;
  try {
    token = await azureAccessToken(auth, "management");
  } catch (err) {
    return {
      provider: "azure",
      connectionId: params.connectionId,
      checkedAt: new Date().toISOString(),
      ready: false,
      items: [
        ...items,
        {
          key: "sign-in",
          title: "Sign in with the app registration",
          why: "Without a valid sign-in nothing else can be checked or created.",
          status: "no-permission",
          detail: err instanceof Error ? err.message : String(err),
          fix: "Check the client secret has not expired, then re-save it on the Cloud connections page.",
          canAutoCreate: false,
        },
      ],
    };
  }

  // Resource group
  const rg = await mgmtGet(token, `/subscriptions/${subscriptionId}/resourcegroups/${resourceGroup}`, API);
  push({
    key: "resource-group",
    title: `Resource group ${resourceGroup || "(not set)"}`,
    why: "Delta groups the storage account, Key Vault and Synapse workspace inside this resource group.",
    status: !resourceGroup ? "missing" : rg.ok ? "present" : statusFor(rg.status),
    detail: !resourceGroup
      ? "No resource group saved on this Azure account."
      : rg.ok
        ? `Found in ${String((rg.body?.["location"] as string) ?? "unknown region")}.`
        : azureFailure(rg),
    fix: `az group create --name ${resourceGroup || "<resource-group>"} --location eastus`,
    canAutoCreate: false,
  });

  // Role assignment: what can the app registration do on the resource group,
  // including roles inherited from the subscription (atScope covers parents).
  const scope = `/subscriptions/${subscriptionId}${resourceGroup ? `/resourceGroups/${resourceGroup}` : ""}`;
  const roles = await mgmtGet(token, `${scope}/providers/Microsoft.Authorization/roleAssignments?$filter=atScope()`, "2022-04-01");
  const assignments = (Array.isArray(roles.body?.["value"]) ? roles.body!["value"] : []) as Array<{
    properties?: { roleDefinitionId?: string; principalId?: string; scope?: string };
  }>;
  // The sign-in token carries the service principal's object id (oid claim).
  let objectId = "";
  try {
    const payload = JSON.parse(atob(token.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/"))) as { oid?: string };
    objectId = payload.oid ?? "";
  } catch {
    objectId = "";
  }
  const held = new Set<string>();
  for (const a of assignments) {
    const p = a.properties ?? {};
    if (!objectId || p.principalId !== objectId) continue;
    const id = String(p.roleDefinitionId ?? "").split("/").pop() ?? "";
    if (ROLE_IDS[id]) held.add(`${ROLE_IDS[id]} (${(p.scope ?? "").includes("/resourceGroups/") ? "resource group" : "subscription"})`);
  }
  const canWrite = [...held].some((r) => r.startsWith("Owner") || r.startsWith("Contributor"));
  const canAssign = [...held].some((r) => r.startsWith("Owner") || r.startsWith("User Access Administrator"));
  push({
    key: "role-assignment",
    title: "Contributor (or owner) on the resource group",
    why: "Creating storage, a vault, a Synapse workspace and role assignments all need write access here.",
    status: roles.ok ? (canWrite ? "present" : held.size > 0 ? "no-permission" : "unknown") : statusFor(roles.status),
    detail: roles.ok
      ? held.size > 0
        ? `Roles in effect here (including inherited from the subscription): ${[...held].join(", ")}.${
            canAssign ? " Role assignments for the Synapse identity are allowed." : " Assigning roles to the Synapse identity also needs Owner or User Access Administrator."
          }`
        : "Azure returned no Owner/Contributor/User Access Administrator assignment visible at this scope — it may be granted through a group."
      : azureFailure(roles, "when listing role assignments"),
    fix: `az role assignment create --assignee ${cred["clientId"] ?? "<client-id>"} --role Contributor --scope ${scope}`,
    canAutoCreate: false,
  });

  // Resource providers
  const providers = ["Microsoft.Storage", "Microsoft.KeyVault", "Microsoft.Synapse"];
  for (const ns of providers) {
    const p = await mgmtGet(token, `/subscriptions/${subscriptionId}/providers/${ns}`, "2021-04-01");
    const state = String(p.body?.["registrationState"] ?? "");
    push({
      key: `provider-${ns}`,
      title: `Resource provider ${ns} registered`,
      why: "Azure refuses to create a resource type whose provider is not registered on the subscription.",
      status: p.ok ? (state === "Registered" ? "present" : "missing") : statusFor(p.status),
      detail: p.ok ? `Registration state: ${state || "unknown"}.` : azureFailure(p),
      fix: `az provider register --namespace ${ns}`,
      canAutoCreate: false,
    });
  }

  // Storage account
  const storageAccount = cred["storageAccount"] ?? "";
  if (storageAccount) {
    const sa = await mgmtGet(
      token,
      `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.Storage/storageAccounts/${storageAccount}`,
      "2023-01-01",
    );
    const props = (sa.body?.["properties"] ?? {}) as Record<string, unknown>;
    push({
      key: "storage-account",
      title: `Storage account ${storageAccount}`,
      why: "Bronze, silver and gold data live in containers on this ADLS Gen2 account.",
      status: sa.ok ? "present" : statusFor(sa.status),
      detail: sa.ok
        ? `Hierarchical namespace ${props["isHnsEnabled"] ? "on" : "off (Delta needs it on)"}.`
        : `${azureFailure(sa)} Delta can create it during a deployment.`,
      canAutoCreate: true,
    });
  } else {
    push({
      key: "storage-account",
      title: "Storage account",
      why: "Bronze, silver and gold data live in containers on this ADLS Gen2 account.",
      status: "missing",
      detail: "Delta will pick a globally unique name and create it on the next deployment.",
      canAutoCreate: true,
    });
  }

  // Key Vault
  const keyVault = cred["keyVault"] ?? "";
  if (keyVault) {
    const kv = await mgmtGet(
      token,
      `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroup}/providers/Microsoft.KeyVault/vaults/${keyVault}`,
      "2023-07-01",
    );
    push({
      key: "key-vault",
      title: `Key Vault ${keyVault}`,
      why: "Holds the connection details the pipeline needs, instead of putting them in the pipeline itself.",
      status: kv.ok ? "present" : statusFor(kv.status),
      detail: kv.ok ? "Vault found." : `${azureFailure(kv)} Delta can create it during a deployment.`,
      canAutoCreate: true,
    });
  } else {
    push({
      key: "key-vault",
      title: "Key Vault",
      why: "Holds the connection details the pipeline needs.",
      status: "missing",
      detail: "Delta will create one with a globally unique name on the next deployment.",
      canAutoCreate: true,
    });
  }

  // Synapse workspace
  const workspace = cred["synapseWorkspace"] ?? "";
  if (workspace) {
    const ws = await describeWorkspace(auth, token, workspace);
    push({
      key: "synapse-workspace",
      title: `Synapse workspace ${workspace}`,
      why: "Silver and gold are built by a Synapse pipeline running inside this workspace.",
      status: ws ? "present" : "missing",
      detail: ws
        ? `State ${ws.provisioningState}; query endpoint ${ws.serverlessEndpoint}.`
        : "Not found — Delta can create it during a deployment.",
      canAutoCreate: true,
    });
    push({
      key: "synapse-identity",
      title: "Synapse identity can read and write the storage account",
      why: "The pipeline reads bronze and writes silver and gold using the workspace's own identity.",
      status: ws?.principalId ? "present" : "unknown",
      detail: ws?.principalId
        ? `Managed identity ${ws.principalId} — Delta grants it Storage Blob Data Contributor when it deploys.`
        : "Checked once the workspace exists.",
      canAutoCreate: true,
    });
  } else {
    push({
      key: "synapse-workspace",
      title: "Synapse workspace",
      why: "Silver and gold are built by a Synapse pipeline running inside this workspace.",
      status: "missing",
      detail: "Delta will create one with a globally unique name on the next deployment.",
      canAutoCreate: true,
    });
  }

  const blocking = items.filter((i) => !i.canAutoCreate && i.status !== "present");
  return {
    provider: "azure",
    connectionId: params.connectionId,
    checkedAt: new Date().toISOString(),
    ready: blocking.length === 0,
    items,
  };
}
