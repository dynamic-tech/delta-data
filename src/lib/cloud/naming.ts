/**
 * Deterministic, globally-unique cloud resource names.
 *
 * Storage accounts, Key Vaults, Synapse workspaces, S3 buckets and GCS buckets
 * all live in a global namespace, so a plausible name is not enough — Delta has
 * to generate a candidate, check it with the provider and retry on collision.
 *
 * Pure so the regression suite can diff the candidates byte-for-byte.
 */

export type ResourceKind =
  | "azure-storage-account"
  | "azure-key-vault"
  | "azure-synapse-workspace"
  | "s3-bucket"
  | "gcs-bucket";

export type NameRule = {
  label: string;
  min: number;
  max: number;
  /** lower-case only */
  lower: boolean;
  /** dashes allowed inside the name */
  dashes: boolean;
  global: true;
};

export const NAME_RULES: Record<ResourceKind, NameRule> = {
  "azure-storage-account": { label: "Azure storage account", min: 3, max: 24, lower: true, dashes: false, global: true },
  "azure-key-vault": { label: "Azure Key Vault", min: 3, max: 24, lower: true, dashes: false, global: true },
  "azure-synapse-workspace": { label: "Synapse workspace", min: 3, max: 45, lower: true, dashes: false, global: true },
  "s3-bucket": { label: "S3 bucket", min: 3, max: 63, lower: true, dashes: false, global: true },
  "gcs-bucket": { label: "Cloud Storage bucket", min: 3, max: 63, lower: true, dashes: false, global: true },
};

/** FNV-1a — small, stable, dependency-free. */
function hash32(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** Short stable suffix derived from the workspace/project seed; `attempt` walks it forward on collision. */
export function nameSuffix(seed: string, attempt = 0): string {
  const h = hash32(`${seed}#${attempt}`);
  return h.toString(36).padStart(6, "0").slice(-6);
}

function normalise(kind: ResourceKind, value: string): string {
  const rule = NAME_RULES[kind];
  let v = value.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
  if (!rule.dashes) v = v.replace(/-/g, "");
  return v.replace(/^-+|-+$/g, "").replace(/-{2,}/g, "-");
}

export function validateName(kind: ResourceKind, name: string): { ok: boolean; message?: string } {
  const rule = NAME_RULES[kind];
  if (name.includes("-")) return { ok: false, message: `${rule.label} names cannot contain hyphens. Use letters and numbers instead.` };
  if (name.length < rule.min || name.length > rule.max) {
    return { ok: false, message: `${rule.label} names must be ${rule.min}-${rule.max} characters (got ${name.length}).` };
  }
  if (rule.lower && name !== name.toLowerCase()) {
    return { ok: false, message: `${rule.label} names must be lower case.` };
  }
  const allowed = rule.dashes ? /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/ : /^[a-z0-9]+$/;
  if (!allowed.test(name)) {
    return {
      ok: false,
      message: rule.dashes
        ? `${rule.label} names may only use letters, numbers and dashes, and cannot start or end with a dash.`
        : `${rule.label} names may only use lower-case letters and numbers.`,
    };
  }
  return { ok: true };
}

/**
 * Candidate names for a resource, most preferred first. Every candidate carries a
 * seed-derived suffix so two workspaces asking for "orders" never collide.
 */
export function candidateNames(kind: ResourceKind, base: string, seed: string, count = 5): string[] {
  const rule = NAME_RULES[kind];
  const out: string[] = [];
  for (let attempt = 0; out.length < count && attempt < count * 4; attempt++) {
    const suffix = nameSuffix(seed, attempt);
    const sep = rule.dashes ? "-" : "";
    const room = rule.max - suffix.length - sep.length;
    const stem = normalise(kind, base).slice(0, Math.max(1, room)).replace(/-+$/g, "") || "delta";
    const candidate = `${stem}${sep}${suffix}`;
    if (validateName(kind, candidate).ok && !out.includes(candidate)) out.push(candidate);
  }
  return out;
}

/** The full set of Azure object names one Delta project needs. */
export type AzureNames = {
  storageAccount: string;
  keyVault: string;
  synapseWorkspace: string;
};

export function azureNamePlan(projectName: string, seed: string): AzureNames {
  const first = (kind: ResourceKind, base: string) => {
    const name = candidateNames(kind, base, seed, 1)[0];
    if (!name) throw new Error(`Could not generate a name for ${NAME_RULES[kind].label}.`);
    return name;
  };
  return {
    storageAccount: first("azure-storage-account", `delta${projectName}`),
    keyVault: first("azure-key-vault", `delta${projectName}kv`),
    synapseWorkspace: first("azure-synapse-workspace", `delta${projectName}syn`),
  };
}

/** Only explicit name fields: never rewrite IDs, regions, URLs, paths, or secrets. */
export function assertResourceNames(values: Record<string, unknown>, keys: readonly string[]) {
  for (const key of keys) {
    const value = values[key];
    if (typeof value === "string" && value.includes("-")) {
      throw new Error(`${key}: resource names cannot contain hyphens. Choose a name without hyphens; existing cloud resources are not renamed automatically.`);
    }
  }
}

export const CLOUD_RESOURCE_FIELDS = ["bucket", "container", "storageAccount", "resourceGroup", "keyVault", "synapseWorkspace", "database", "table", "workgroup", "athenaWorkgroup"] as const;

/** Compact generated infrastructure names, retaining provider-compatible letters/numbers. */
export function resourceStem(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "") || "delta";
}
