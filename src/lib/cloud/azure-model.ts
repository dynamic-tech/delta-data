/**
 * Azure identity + resource model, sourced from Microsoft Learn:
 *  - Application and service principal objects in Microsoft Entra ID
 *  - Managed identities for Azure resources
 *  - Azure RBAC built-in roles / role assignments
 *  - ARM async operations and common deployment error codes
 *
 * Key rule: app registration (application object) is identified by appId = clientId
 * and is used to sign in. Its per-tenant instance is the service principal
 * ("Enterprise application"), which has its OWN object id. Role assignments
 * reference that object id as principalId. Display names (principalName,
 * signInName, displayName) are never identifiers.
 */

export const BUILTIN_ROLES = {
  Owner: "8e3af657-a8ff-443c-a75c-2fe8c4bcb635",
  Contributor: "b24988ac-6180-42a0-ab88-20f7382dd24c",
  Reader: "acdd72a7-3385-48ef-bd42-f606fba81ae7",
  "User Access Administrator": "18d7d88d-d35e-4fb5-a5c3-7773c20a72d9",
  "Role Based Access Control Administrator": "f58310d9-a9f6-439a-9e8d-f62e7b41a168",
  "Storage Blob Data Contributor": "ba92f5b4-2d11-453d-a403-e96b0029c9fe",
  "Storage Blob Data Reader": "2a2b9908-6ea1-4ae2-8e65-a410df84e7d1",
  "Key Vault Secrets User": "4633458b-17de-408a-b874-0445c86b69e6",
  "Key Vault Secrets Officer": "b86a8fe4-44ce-4948-aee5-eccb2c155cd7",
  "Key Vault Administrator": "00482a5a-887f-4fb3-b363-3b7fe8e74483",
} as const;
export type BuiltinRole = keyof typeof BUILTIN_ROLES;

const ROLE_BY_ID: Record<string, BuiltinRole> = Object.fromEntries(
  Object.entries(BUILTIN_ROLES).map(([k, v]) => [v, k as BuiltinRole]),
);

/** Role name from a roleDefinitionId (full resource id or bare GUID). */
export function roleNameFromDefinitionId(roleDefinitionId: string | undefined | null): BuiltinRole | null {
  const id = String(roleDefinitionId ?? "").split("/").pop()?.toLowerCase() ?? "";
  return ROLE_BY_ID[id] ?? null;
}

export const PRINCIPAL_TYPES = ["User", "Group", "ServicePrincipal", "ForeignGroup", "Device"] as const;
export type PrincipalType = (typeof PRINCIPAL_TYPES)[number];

/** Plain-language meaning of each identifier Azure returns. */
export const FIELD_GLOSSARY: Record<string, string> = {
  tenantId: "Directory (Microsoft Entra tenant) GUID. Token claim: tid.",
  subscriptionId: "Subscription GUID; belongs to exactly one tenant.",
  appId: "Application (client) ID of the app registration. Same value on its service principal. Used to sign in.",
  clientId: "Same as appId for app registrations; for a user-assigned managed identity, its own client id.",
  objectId: "Directory object GUID. App registration and service principal each have a DIFFERENT object id.",
  oid: "Token claim holding the signed-in identity's object id (the service principal's for app sign-in).",
  principalId: "Object id of the user, group or service principal a role is assigned to — never the appId.",
  principalName: "Display/sign-in name. Informational only; never match or assign by it.",
  principalType: "User | Group | ServicePrincipal (managed identities are ServicePrincipal).",
  roleDefinitionId: "Resource id ending in the role's fixed GUID (same in every tenant for built-in roles).",
  roleAssignmentName: "The assignment's own GUID; must be unique per scope — derive deterministically.",
  provisioningState: "Succeeded | Failed | Canceled are terminal; anything else is still running.",
  correlationId: "x-ms-correlation-request-id; quote it when contacting Azure support.",
};

export type ResourceId = {
  subscriptionId: string | null;
  resourceGroup: string | null;
  provider: string | null;
  types: string[];
  names: string[];
};

/** Parses /subscriptions/{s}/resourceGroups/{rg}/providers/{ns}/{type}/{name}[/{child}/{name}]. */
export function parseResourceId(id: string): ResourceId {
  const parts = id.split("/").filter(Boolean);
  const out: ResourceId = { subscriptionId: null, resourceGroup: null, provider: null, types: [], names: [] };
  for (let i = 0; i < parts.length; i++) {
    const k = parts[i]!.toLowerCase();
    if (k === "subscriptions") out.subscriptionId = parts[++i] ?? null;
    else if (k === "resourcegroups") out.resourceGroup = parts[++i] ?? null;
    else if (k === "providers") {
      out.provider = parts[++i] ?? null;
      for (i = i + 1; i < parts.length; i += 2) {
        out.types.push(parts[i]!);
        if (parts[i + 1] !== undefined) out.names.push(parts[i + 1]!);
      }
    }
  }
  return out;
}

export function buildResourceId(sub: string, rg: string, provider: string, type: string, name: string): string {
  return `/subscriptions/${sub}/resourceGroups/${rg}/providers/${provider}/${type}/${name}`;
}

/** True when `scope` equals or is a parent of `target` (inheritance). Case-insensitive like Azure. */
export function scopeCovers(scope: string, target: string): boolean {
  const s = scope.toLowerCase().replace(/\/+$/, "");
  const t = target.toLowerCase().replace(/\/+$/, "");
  return s === "/" || t === s || t.startsWith(`${s}/`);
}

export type Assignment = { roleDefinitionId?: string; principalId?: string; principalType?: string; scope?: string };

/**
 * Roles in effect for an identity at `target`. `principalIds` holds the identity's
 * object id plus the object ids of groups it belongs to.
 */
export function effectiveRoles(assignments: Assignment[], principalIds: string[], target: string) {
  const ids = new Set(principalIds.map((p) => p.toLowerCase()));
  const held: Array<{ role: BuiltinRole; scope: string; viaGroup: boolean }> = [];
  for (const a of assignments) {
    if (!a.principalId || !ids.has(a.principalId.toLowerCase())) continue;
    if (a.scope && !scopeCovers(a.scope, target)) continue;
    const role = roleNameFromDefinitionId(a.roleDefinitionId);
    if (role) held.push({ role, scope: a.scope ?? target, viaGroup: a.principalType === "Group" });
  }
  const has = (...r: BuiltinRole[]) => held.some((h) => r.includes(h.role));
  return {
    held,
    canWrite: has("Owner", "Contributor"),
    canAssignRoles: has("Owner", "User Access Administrator", "Role Based Access Control Administrator"),
  };
}

/** Decodes (without verifying) the claims Delta needs from an Azure token. */
export function tokenClaims(token: string): { tid?: string; oid?: string; appid?: string; azp?: string; idtyp?: string } {
  const payload = token.replace(/^Bearer\s+/i, "").split(".")[1];
  if (!payload) return {};
  try {
    const b64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="))) as Record<string, string>;
  } catch {
    return {};
  }
}

/** az CLI fix that avoids a Graph lookup (works for restricted identities). */
export function roleAssignCommand(objectId: string | null, clientId: string | null, role: BuiltinRole, scope: string) {
  if (objectId) {
    return `az role assignment create --assignee-object-id ${objectId} --assignee-principal-type ServicePrincipal --role "${role}" --scope ${scope}`;
  }
  return `az role assignment create --assignee ${clientId ?? "<client-id>"} --role "${role}" --scope ${scope}`;
}

export type AzureErrorInfo = { code: string; message: string; fix: string | null; retryable: boolean };

const FIXES: Record<string, { fix: string; retryable?: boolean }> = {
  AuthorizationFailed: { fix: "The service principal lacks a role at this scope. Grant Contributor (and User Access Administrator for role assignments)." },
  LinkedAuthorizationFailed: { fix: "A linked resource needs permission too — grant the role on the referenced resource or its resource group." },
  MissingSubscriptionRegistration: { fix: "Register the resource provider: az provider register --namespace <namespace>." },
  StorageAccountAlreadyTaken: { fix: "That storage account name is used globally. Delta will pick a new unique name." },
  VaultAlreadyExists: { fix: "Key Vault names are global (and soft-deleted vaults keep the name). Pick a new name or purge the deleted vault." },
  InvalidTemplate: { fix: "The template is malformed. Delta will re-validate and regenerate it." },
  InvalidTemplateDeployment: { fix: "Azure rejected the deployment during validation — see the inner error details." },
  PrincipalNotFound: { fix: "The new identity has not replicated yet. Retrying shortly usually succeeds.", retryable: true },
  RoleAssignmentExists: { fix: "The role is already assigned — treated as success." },
  QuotaExceeded: { fix: "Request a quota increase for this region or choose another region." },
  SkuNotAvailable: { fix: "This size is not offered in the region. Choose another region or SKU." },
  ResourceGroupNotFound: { fix: "Create the resource group first: az group create." },
  Conflict: { fix: "Another operation is running on this resource. Retrying shortly.", retryable: true },
  TooManyRequests: { fix: "Azure is throttling requests. Retrying after the requested delay.", retryable: true },
  InvalidAuthenticationToken: { fix: "The sign-in token was rejected. Check the tenant, client ID and client secret." },
};

/** Walks nested error / details / deployment operation errors and returns the most specific one. */
export function parseAzureError(body: unknown, status?: number): AzureErrorInfo {
  const flat: Array<{ code?: string; message?: string }> = [];
  const walk = (e: unknown) => {
    if (typeof e === "string") {
      try {
        walk(JSON.parse(e));
      } catch {
        flat.push({ message: e });
      }
      return;
    }
    if (!e || typeof e !== "object") return;
    const o = e as Record<string, unknown>;
    const err = (o["error"] ?? o) as Record<string, unknown>;
    if (err["code"] || err["message"]) flat.push({ code: err["code"] as string, message: err["message"] as string });
    if (Array.isArray(err["details"])) for (const detail of err["details"]) walk(detail);
    if (err["innererror"]) walk(err["innererror"]);
    if (err["innerError"]) walk(err["innerError"]);
    if (typeof err["message"] === "string" && err["message"].trim().startsWith("{")) {
      try {
        walk(JSON.parse(err["message"]));
      } catch {
        /* not JSON */
      }
    }
  };
  walk(body);
  const specific = [...flat].reverse().find((e) => e.code && FIXES[e.code]) ?? flat[flat.length - 1] ?? flat[0];
  const code = specific?.code ?? (status === 429 ? "TooManyRequests" : status ? `HTTP${status}` : "Unknown");
  const known = FIXES[code];
  return {
    code,
    message: flat.map((e) => [e.code, e.message].filter(Boolean).join(": ")).filter(Boolean).join(" | ").slice(0, 900) || `Azure replied ${status ?? "with an error"}`,
    fix: known?.fix ?? null,
    retryable: !!known?.retryable || status === 429 || (status !== undefined && status >= 500),
  };
}

export const TERMINAL_STATES = ["succeeded", "failed", "canceled", "cancelled"];
export function isTerminal(state: string | undefined | null) {
  return TERMINAL_STATES.includes(String(state ?? "").toLowerCase());
}

/** Short identity primer injected into the agent's instructions. */
export const AZURE_IDENTITY_PRIMER = `## Azure identities and IDs
- Tenant (directory) = tenantId / token tid. Subscription belongs to one tenant.
- App registration = application object; appId = client ID (used to sign in); holds secrets/certificates.
- Service principal = "Enterprise application", the app's instance in a tenant; has its OWN object id, which role assignments use as principalId. Same appId as the registration.
- Managed identity = service principal Azure creates for a resource: identity.principalId (object id) and identity.tenantId; user-assigned ones also have a clientId.
- Role definition GUIDs are fixed per built-in role; a role assignment has its own GUID name, a scope, principalId and principalType. Roles inherit downward (management group > subscription > resource group > resource) and through group membership.
- Never treat principalName, signInName or displayName as an identifier, and never pass the appId where an object id is required.`;
