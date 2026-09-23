/**
 * Azure directory pinning.
 *
 * The first time an Azure account is authenticated, its directory (tenant) and
 * subscription are remembered on the connection. Later edits or
 * re-authentications must stay in that directory: a mistyped or pasted-over
 * tenant would otherwise silently point Delta at a different Azure directory
 * and deploy into the wrong subscription.
 *
 * Pure module — shared by the server function and the tests.
 */

/**
 * Directories that must never be deployed into, whatever a credential says.
 * 72f988bf-… is Microsoft's own corporate directory: resources must never be
 * created there.
 */
export const MICROSOFT_HOME_TENANT_ID = "72f988bf-86f1-41af-91ab-2d7cd011db47";
export const BLOCKED_TENANT_IDS: readonly string[] = [MICROSOFT_HOME_TENANT_ID];

export type TenantPin = {
  tenantId: string | null;
  subscriptionId: string | null;
};

export type TenantPinCheck =
  | { ok: true; pin: TenantPin; changed: boolean }
  | { ok: false; message: string };

/** True when the directory is on the never-deploy list. */
export function isBlockedTenant(value: unknown): boolean {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  return id !== "" && BLOCKED_TENANT_IDS.includes(id);
}

export function blockedTenantMessage(value: unknown) {
  return (
    `Directory (tenant) ${typeof value === "string" ? value.trim() : value} is blocked in Delta and can never be used ` +
    "for deployments or resource creation. Use your own Azure directory and its subscription instead."
  );
}


function norm(value: unknown): string | null {
  const s = typeof value === "string" ? value.trim() : "";
  return s === "" ? null : s.toLowerCase();
}

function raw(value: unknown): string | null {
  const s = typeof value === "string" ? value.trim() : "";
  return s === "" ? null : s;
}

/**
 * Compare the incoming Azure values against what is pinned on the connection.
 *
 * @param pin      what was stored the first time this account was authenticated
 * @param incoming the values being saved now
 * @param opts     allowChange: the member explicitly confirmed a directory move
 */
export function checkTenantPin(
  pin: TenantPin,
  incoming: { tenantId?: unknown; subscriptionId?: unknown },
  opts: { allowChange?: boolean } = {},
): TenantPinCheck {
  // A blocked directory is refused outright — confirming the change cannot override it.
  if (isBlockedTenant(incoming.tenantId)) return { ok: false, message: blockedTenantMessage(incoming.tenantId) };

  const pinnedTenant = norm(pin.tenantId);
  const pinnedSub = norm(pin.subscriptionId);
  const nextTenant = norm(incoming.tenantId);
  const nextSub = norm(incoming.subscriptionId);


  const tenantMoved = pinnedTenant != null && nextTenant != null && pinnedTenant !== nextTenant;
  const subMoved = pinnedSub != null && nextSub != null && pinnedSub !== nextSub;

  if ((tenantMoved || subMoved) && !opts.allowChange) {
    const parts: string[] = [];
    if (tenantMoved) parts.push(`directory (tenant) ${pin.tenantId} → ${raw(incoming.tenantId)}`);
    if (subMoved) parts.push(`subscription ${pin.subscriptionId} → ${raw(incoming.subscriptionId)}`);
    return {
      ok: false,
      message:
        `This Azure account is pinned to a different ${parts.join(" and ")}. ` +
        "Confirm the change to move it, or create a separate Azure account for the other directory.",
    };
  }

  return {
    ok: true,
    changed: tenantMoved || subMoved,
    // Keep the existing pin whenever nothing new was supplied.
    pin: {
      tenantId: raw(incoming.tenantId) ?? pin.tenantId ?? null,
      subscriptionId: raw(incoming.subscriptionId) ?? pin.subscriptionId ?? null,
    },
  };
}

export type DeployTargetCheck =
  | { ok: true; tenantId: string; subscriptionId: string }
  | { ok: false; message: string };

/**
 * Last gate before anything is created in Azure: the credentials must name a
 * directory that is allowed, that matches the account's pinned directory, and a
 * subscription that matches the pinned subscription.
 */
export function checkDeployTarget(
  pin: TenantPin,
  cred: { tenantId?: unknown; subscriptionId?: unknown },
): DeployTargetCheck {
  const tenantId = raw(cred.tenantId);
  const subscriptionId = raw(cred.subscriptionId);

  if (!tenantId) return { ok: false, message: "This Azure account has no directory (tenant) ID, so Delta cannot tell which directory it would deploy into." };
  if (isBlockedTenant(tenantId)) return { ok: false, message: blockedTenantMessage(tenantId) };
  if (isBlockedTenant(pin.tenantId)) return { ok: false, message: blockedTenantMessage(pin.tenantId) };
  if (!subscriptionId) return { ok: false, message: "This Azure account has no subscription ID, so Delta cannot confirm which subscription it would deploy into." };

  const pinnedTenant = norm(pin.tenantId);
  if (pinnedTenant != null && pinnedTenant !== norm(tenantId)) {
    return {
      ok: false,
      message:
        `The stored sign-in details point at directory ${tenantId}, but this account is pinned to ${pin.tenantId}. ` +
        "Nothing was deployed. Re-save the credentials for the pinned directory, or create a separate Azure account.",
    };
  }
  const pinnedSub = norm(pin.subscriptionId);
  if (pinnedSub != null && pinnedSub !== norm(subscriptionId)) {
    return {
      ok: false,
      message:
        `The stored sign-in details point at subscription ${subscriptionId}, but this account is pinned to ${pin.subscriptionId}. ` +
        "Nothing was deployed — confirm which subscription is correct on the Cloud connections page.",
    };
  }
  return { ok: true, tenantId, subscriptionId };
}

/** Checks the directory Azure itself issued the token for against what was expected. */
export function checkIssuedTenant(expectedTenantId: string, issuedTenantId: unknown): DeployTargetCheck | null {
  const issued = raw(issuedTenantId);
  if (!issued) return null;
  if (isBlockedTenant(issued)) return { ok: false, message: blockedTenantMessage(issued) };
  if (norm(issued) !== norm(expectedTenantId)) {
    return {
      ok: false,
      message:
        `Azure signed Delta in to directory ${issued}, not the expected ${expectedTenantId}. ` +
        "Nothing was deployed — check the app registration's directory.",
    };
  }
  return { ok: true, tenantId: issued, subscriptionId: "" };
}


/** True when stored credentials still match the connection's pinned directory. */
export function tenantMatchesPin(pin: TenantPin, cred: { tenantId?: unknown; subscriptionId?: unknown }) {
  const pinnedTenant = norm(pin.tenantId);
  const credTenant = norm(cred.tenantId);
  if (pinnedTenant == null || credTenant == null) return true;
  return pinnedTenant === credTenant;
}
