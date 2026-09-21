/**
 * Availability probes for globally-unique cloud names, plus a picker that walks
 * the deterministic candidate list until the provider confirms one is free.
 */
import { candidateNames, validateName, type ResourceKind } from "./naming";
import { signedFetch, type AwsCreds } from "./sigv4.server";

export type Availability = { available: boolean; reason?: string };

async function text(res: Response) {
  try {
    return await res.text();
  } catch {
    return "";
  }
}

const MGMT = "https://management.azure.com";

export async function azureStorageAccountAvailable(
  token: string,
  subscriptionId: string,
  name: string,
): Promise<Availability> {
  const res = await fetch(
    `${MGMT}/subscriptions/${subscriptionId}/providers/Microsoft.Storage/checkNameAvailability?api-version=2023-01-01`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name, type: "Microsoft.Storage/storageAccounts" }),
    },
  );
  if (!res.ok) return { available: false, reason: `name check failed (${res.status}): ${(await text(res)).slice(0, 200)}` };
  const json = (await res.json()) as { nameAvailable?: boolean; message?: string };
  return { available: json.nameAvailable === true, ...(json.message ? { reason: json.message } : {}) };
}

export async function azureKeyVaultAvailable(
  token: string,
  subscriptionId: string,
  name: string,
): Promise<Availability> {
  const res = await fetch(
    `${MGMT}/subscriptions/${subscriptionId}/providers/Microsoft.KeyVault/checkNameAvailability?api-version=2023-07-01`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name, type: "Microsoft.KeyVault/vaults" }),
    },
  );
  if (!res.ok) return { available: false, reason: `name check failed (${res.status}): ${(await text(res)).slice(0, 200)}` };
  const json = (await res.json()) as { nameAvailable?: boolean; message?: string };
  return { available: json.nameAvailable === true, ...(json.message ? { reason: json.message } : {}) };
}

export async function azureSynapseWorkspaceAvailable(
  token: string,
  subscriptionId: string,
  name: string,
): Promise<Availability> {
  const res = await fetch(
    `${MGMT}/subscriptions/${subscriptionId}/providers/Microsoft.Synapse/checkNameAvailability?api-version=2021-06-01`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name, type: "Microsoft.Synapse/workspaces" }),
    },
  );
  // Some subscriptions have not registered the provider yet — treat as unknown-but-usable.
  if (res.status === 404 || res.status === 409) return { available: true, reason: "provider name check unavailable" };
  if (!res.ok) return { available: false, reason: `name check failed (${res.status}): ${(await text(res)).slice(0, 200)}` };
  const json = (await res.json()) as { available?: boolean; nameAvailable?: boolean; message?: string };
  const ok = json.available ?? json.nameAvailable ?? false;
  return { available: ok === true, ...(json.message ? { reason: json.message } : {}) };
}

export async function s3BucketAvailable(creds: AwsCreds, bucket: string): Promise<Availability> {
  const res = await signedFetch(creds, "s3", {
    url: `https://${bucket}.s3.${creds.region}.amazonaws.com/`,
    method: "HEAD",
  });
  if (res.status === 404) return { available: true };
  if (res.status === 403) return { available: false, reason: "the name is taken by another account" };
  if (res.ok) return { available: false, reason: "a bucket with this name already exists" };
  return { available: false, reason: `bucket check returned ${res.status}` };
}

/**
 * Walks the deterministic candidates until a probe confirms one is free.
 * Returns the first candidate plus the reason when nothing was available.
 */
export async function pickAvailableName(
  kind: ResourceKind,
  base: string,
  seed: string,
  probe: (name: string) => Promise<Availability>,
  attempts = 5,
): Promise<{ name: string; available: boolean; tried: string[]; reason?: string }> {
  const candidates = candidateNames(kind, base, seed, attempts);
  const tried: string[] = [];
  let lastReason: string | undefined;
  for (const name of candidates) {
    if (!validateName(kind, name).ok) continue;
    tried.push(name);
    const result = await probe(name);
    if (result.available) return { name, available: true, tried };
    lastReason = result.reason;
  }
  return {
    name: candidates[0] ?? base,
    available: false,
    tried,
    ...(lastReason ? { reason: lastReason } : {}),
  };
}
