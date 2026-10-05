/**
 * Resolves and double-checks the Azure directory + subscription before anything
 * is created.
 *
 * Every Azure deployment goes through this module, so a blocked directory (such
 * as Microsoft's own corporate tenant), a directory that disagrees with the
 * account's pin, or a subscription that lives in another directory can never be
 * deployed into.
 */
import {
  checkDeployTarget,
  checkIssuedTenant,
  isBlockedTenant,
  blockedTenantMessage,
  type TenantPin,
} from "@/lib/cloud/tenant-pin";

export type AzureTarget = {
  token: string;
  tenantId: string;
  subscriptionId: string;
  subscriptionName: string | null;
  resourceGroup: string;
  location: string | null;
};

type Cred = Record<string, unknown>;
type Log = (step: string, message: string, opts?: { level?: "info" | "warn" | "error"; detail?: unknown }) => Promise<void>;

/** Reads the tid (directory) claim out of an Azure access token, without verifying it. */
export function tokenTenant(accessToken: string): string | null {
  const payload = accessToken.split(".")[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(payload.length / 4) * 4, "="));
    const claims = JSON.parse(json) as { tid?: string };
    return typeof claims.tid === "string" ? claims.tid : null;
  } catch {
    return null;
  }
}

async function body(res: Response) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

/**
 * Signs in and confirms the directory and subscription.
 *
 * @param pin the directory/subscription pinned on the cloud connection
 */
export async function resolveAzureTarget(args: {
  cred: Cred;
  pin: TenantPin;
  resourceGroup?: string;
  log?: Log;
}): Promise<AzureTarget> {
  const gate = checkDeployTarget(args.pin, args.cred);
  if (!gate.ok) throw new Error(gate.message);
  const { tenantId, subscriptionId } = gate;

  const clientId = String(args.cred["clientId"] ?? "");
  const clientSecret = String(args.cred["clientSecret"] ?? "");
  if (!clientId || !clientSecret) {
    throw new Error("This Azure account needs an app registration (client ID and client secret) before Delta can deploy.");
  }

  await args.log?.("azure:tenant", `Signing in to directory ${tenantId}`);
  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      client_id: clientId,
      client_secret: clientSecret,
      scope: "https://management.azure.com/.default",
    }),
  });
  if (!res.ok) throw new Error(`Azure sign-in failed (${res.status}): ${(await body(res)).slice(0, 400)}`);
  const token = (await res.json() as { access_token: string }).access_token;

  const issued = checkIssuedTenant(tenantId, tokenTenant(token));
  if (issued && !issued.ok) throw new Error(issued.message);
  const { tokenClaims } = await import("@/lib/cloud/azure-model");
  const claims = tokenClaims(token);
  await args.log?.(
    "azure:identity",
    `Signed in as app (client ID) ${clientId}; its service principal object ID is ${claims.oid ?? "unknown"} — roles must be granted to that object ID.`,
  );

  // Confirm the subscription itself: it must exist, be enabled, and belong to this directory.
  const subRes = await fetch(`https://management.azure.com/subscriptions/${subscriptionId}?api-version=2022-12-01`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (subRes.status === 404 || subRes.status === 403) {
    throw new Error(
      `Subscription ${subscriptionId} is not visible to this app registration (Azure replied ${subRes.status}). ` +
        "Nothing was deployed — check the subscription ID and that the app registration has a role on it.",
    );
  }
  if (!subRes.ok) throw new Error(`Could not read subscription ${subscriptionId} (${subRes.status}): ${(await body(subRes)).slice(0, 300)}`);
  const sub = (await subRes.json()) as {
    subscriptionId?: string;
    displayName?: string;
    state?: string;
    tenantId?: string;
  };
  if (isBlockedTenant(sub.tenantId)) throw new Error(blockedTenantMessage(sub.tenantId));
  if (sub.tenantId && sub.tenantId.toLowerCase() !== tenantId.toLowerCase()) {
    throw new Error(
      `Subscription ${subscriptionId} belongs to directory ${sub.tenantId}, not ${tenantId}. Nothing was deployed.`,
    );
  }
  if (sub.state && sub.state !== "Enabled") {
    throw new Error(`Subscription ${subscriptionId} is ${sub.state}, so resources cannot be created in it.`);
  }

  const resourceGroup = (args.resourceGroup || String(args.cred["resourceGroup"] ?? "")).trim();
  if (!resourceGroup) throw new Error("This Azure account has no resource group set, so Delta has nowhere to create resources.");

  const rgRes = await fetch(
    `https://management.azure.com/subscriptions/${subscriptionId}/resourcegroups/${resourceGroup}?api-version=2021-04-01`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (rgRes.status === 404) {
    throw new Error(`Resource group ${resourceGroup} does not exist in subscription ${subscriptionId}. Nothing was deployed.`);
  }
  const rg = rgRes.ok ? ((await rgRes.json()) as { location?: string }) : { location: undefined };

  await args.log?.(
    "azure:tenant",
    `Confirmed directory ${tenantId} and subscription ${sub.displayName ?? subscriptionId} (${subscriptionId}), resource group ${resourceGroup}`,
  );

  return {
    token,
    tenantId,
    subscriptionId,
    subscriptionName: sub.displayName ?? null,
    resourceGroup,
    location: rg.location ?? null,
  };
}

/** Asks Azure to validate the ARM template before it is deployed. */
export async function validateArmTemplate(
  target: AzureTarget,
  deploymentName: string,
  template: unknown,
): Promise<{ ok: boolean; message: string | null }> {
  const url =
    `https://management.azure.com/subscriptions/${target.subscriptionId}/resourcegroups/${target.resourceGroup}` +
    `/providers/Microsoft.Resources/deployments/${deploymentName}/validate?api-version=2021-04-01`;
  const res = await fetch(url, {
    method: "POST",
    headers: { authorization: `Bearer ${target.token}`, "content-type": "application/json" },
    body: JSON.stringify({ properties: { mode: "Incremental", template } }),
  });
  const text = await body(res);
  if (res.ok) return { ok: true, message: null };
  let message = text.slice(0, 700);
  try {
    const { parseAzureError } = await import("@/lib/cloud/azure-model");
    const e = parseAzureError(JSON.parse(text), res.status);
    message = `${e.code}: ${e.message}${e.fix ? ` — ${e.fix}` : ""}`.slice(0, 900);
  } catch {
    /* keep the raw body */
  }
  return { ok: false, message: message || `Azure rejected the template (${res.status})` };
}
