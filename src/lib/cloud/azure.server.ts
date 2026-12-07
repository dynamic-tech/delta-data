import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "./naming";
import { sanitizeBucket, sanitizeName, type ColumnDef, type LoadInput, type LoadResult } from "./types";
import type { LoadTarget } from "./types";

const enc = new TextEncoder();

function b64ToBytes(b64: string) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array) {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

async function sharedKeyAuth(
  account: string,
  accountKey: string,
  method: string,
  url: URL,
  headers: Record<string, string>,
  contentLength: number,
) {
  const canonicalHeaders = Object.keys(headers)
    .filter((h) => h.startsWith("x-ms-"))
    .sort()
    .map((h) => `${h}:${headers[h].trim()}`)
    .join("\n");
  const canonicalResource =
    `/${account}${url.pathname}` +
    Array.from(url.searchParams.keys())
      .sort()
      .map((k) => `\n${k.toLowerCase()}:${url.searchParams.get(k)}`)
      .join("");
  const stringToSign = [
    method,
    "", // Content-Encoding
    "", // Content-Language
    contentLength > 0 ? String(contentLength) : "",
    "", // Content-MD5
    headers["content-type"] ?? "",
    "", // Date (using x-ms-date)
    "",
    "",
    "",
    "",
    "",
    canonicalHeaders,
    canonicalResource,
  ].join("\n");

  const key = await crypto.subtle.importKey(
    "raw",
    b64ToBytes(accountKey) as unknown as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(stringToSign)));
  return `SharedKey ${account}:${bytesToB64(sig)}`;
}

export async function azureBlobFetch(
  account: string,
  accountKey: string,
  method: string,
  urlStr: string,
  body?: Uint8Array,
  extraHeaders: Record<string, string> = {},
) {
  const url = new URL(urlStr);
  const headers: Record<string, string> = {
    "x-ms-date": new Date().toUTCString(),
    "x-ms-version": "2021-08-06",
    ...extraHeaders,
  };
  const len = body?.byteLength ?? 0;
  const authorization = await sharedKeyAuth(account, accountKey, method, url, headers, len);
  return fetch(url.toString(), {
    method,
    headers: { ...headers, authorization, ...(len ? { "content-length": String(len) } : {}) },
    body: body as BodyInit | undefined,
  });
}

function sqlType(t: ColumnDef["type"]) {
  switch (t) {
    case "integer":
      return "BIGINT";
    case "float":
      return "FLOAT";
    case "boolean":
      return "BIT";
    case "timestamp":
      return "DATETIME2";
    default:
      return "NVARCHAR(4000)";
  }
}

export async function prepareAzureStorageCredentials(credentials: Record<string, unknown>, target: LoadTarget) {
  assertResourceNames(credentials, CLOUD_RESOURCE_FIELDS);
  assertResourceNames(target, CLOUD_RESOURCE_FIELDS);
  if (credentials.storageAccount && credentials.storageAccountKey) return credentials;
  if (!credentials.tenantId || !credentials.clientId || !credentials.clientSecret || !credentials.subscriptionId) return credentials;
  const { resolveAzureTarget } = await import("./azure-target.server");
  const { armRequest } = await import("./azure-http.server");
  const resolved = await resolveAzureTarget({ cred: credentials, pin: { tenantId: String(credentials.tenantId), subscriptionId: String(credentials.subscriptionId) } });
  const storagePath = (account: string) => `/subscriptions/${resolved.subscriptionId}/resourceGroups/${resolved.resourceGroup}/providers/Microsoft.Storage/storageAccounts/${account}`;
  let account = String(credentials.storageAccount ?? "");
  if (!account) {
    const { pickAvailableName, azureStorageAccountAvailable } = await import("./naming.server");
    const picked = await pickAvailableName("azure-storage-account", `delta${target.table || "lake"}`, `${resolved.subscriptionId}:${resolved.resourceGroup}`, async (candidate) => {
      const existing = await armRequest(resolved.token, "GET", storagePath(candidate), { apiVersion: "2023-01-01" });
      if (existing.ok) return { available: true };
      if (existing.status !== 404) throw new Error(`Cannot check storage account ${candidate}: ${existing.error?.message}`);
      return azureStorageAccountAvailable(resolved.token, resolved.subscriptionId, candidate);
    });
    if (!picked.available) throw new Error(`No Azure storage account name is available: ${picked.reason ?? picked.tried.join(", ")}`);
    account = picked.name;
  }
  if (!/^[a-z0-9]{3,24}$/.test(account)) throw new Error("Azure storage account names must be 3-24 lowercase letters and numbers.");
  const existing = await armRequest<{ properties?: { isHnsEnabled?: boolean } }>(resolved.token, "GET", storagePath(account), { apiVersion: "2023-01-01" });
  if (existing.status === 404) {
    const created = await armRequest(resolved.token, "PUT", storagePath(account), {
      apiVersion: "2023-01-01", waitForCompletion: true,
      body: { location: target.region || resolved.location || "eastus", kind: "StorageV2", sku: { name: "Standard_LRS" }, properties: { isHnsEnabled: true, minimumTlsVersion: "TLS1_2", allowBlobPublicAccess: false, supportsHttpsTrafficOnly: true } },
    });
    if (!created.ok) throw new Error(`Creating Azure storage account ${account} failed: ${created.error?.message}`);
  } else if (!existing.ok) {
    throw new Error(`Reading Azure storage account ${account} failed: ${existing.error?.message}`);
  } else if (!existing.body?.properties?.isHnsEnabled) {
    throw new Error(`Storage account ${account} is not ADLS Gen2 (hierarchical namespace is disabled). Use an HNS-enabled account for Synapse deployment.`);
  }
  const keys = await armRequest<{ keys?: Array<{ value?: string }> }>(resolved.token, "POST", `${storagePath(account)}/listKeys`, { apiVersion: "2023-01-01" });
  const accountKey = keys.body?.keys?.[0]?.value;
  if (!keys.ok || !accountKey) throw new Error(`Could not obtain a storage access key for ${account}: ${keys.error?.message ?? "Azure returned no keys"}. Grant storageAccounts/listKeys/action or supply a storage account key.`);
  return { ...credentials, storageAccount: account, storageAccountKey: accountKey };
}

export async function runAzureLoad(input: LoadInput): Promise<LoadResult> {
  const c = await prepareAzureStorageCredentials(input.credentials, input.target) as Record<string, string>;
  const account = c.storageAccount;
  const accountKey = c.storageAccountKey;
  if (!account || !accountKey) throw new Error("Azure connection is missing storageAccount / storageAccountKey");

  const container = sanitizeBucket(input.target.bucket || c.container || "");
  const prefix = (input.target.prefix || "bronze").replace(/^\/+|\/+$/g, "");
  const schema = sanitizeName(input.target.database || "delta_bronze");
  const table = sanitizeName(input.target.table || "dataset");
  const base = `https://${account}.blob.core.windows.net`;

  await input.log("blob:container", `Ensuring container ${container}`);
  const created = await azureBlobFetch(account, accountKey, "PUT", `${base}/${container}?restype=container`);
  if (!created.ok && !(created.status === 409 && created.headers.get("x-ms-error-code") === "ContainerAlreadyExists")) {
    throw new Error(`Azure container create failed (${created.status}): ${await created.text()}`);
  }

  const blobPath = `${prefix}/${table}/${input.file.name}`;
  const encodedBlobPath = blobPath.split("/").map(encodeURIComponent).join("/");
  await input.log("blob:upload", `Uploading ${input.file.bytes.byteLength} bytes to ${container}/${blobPath}`);
  const put = await azureBlobFetch(account, accountKey, "PUT", `${base}/${container}/${encodedBlobPath}`, input.file.bytes, {
    "x-ms-blob-type": "BlockBlob",
    "content-type": input.file.contentType,
  });
  if (!put.ok) throw new Error(`Azure blob upload failed (${put.status}): ${await put.text()}`);

  const location = `abfss://${container}@${account}.dfs.core.windows.net/${prefix}/${table}/`;
  const ddl = `-- Synapse serverless SQL / Fabric external table over the landed CSV
CREATE EXTERNAL TABLE ${schema}.${table} (
${input.columns.map((col) => `  [${col.name}] ${sqlType(col.type)}`).join(",\n")}
)
WITH (
  LOCATION = '${prefix}/${table}/',
  DATA_SOURCE = [${schema}_src],   -- EXTERNAL DATA SOURCE pointing at ${location}
  FILE_FORMAT = [csv_with_header]
);`;

  await input.log("done", `Landed in Azure Blob at ${container}/${blobPath}`);
  return {
    location,
    warehouse: `synapse-external:${schema}.${table}`,
    ddl,
    notes: [
      "Data is landed in ADLS/Blob storage. Run the returned external-table DDL in Synapse serverless SQL or Fabric to expose it for querying.",
      "Dedicated SQL pool ingestion (COPY INTO) can reuse the same blob path without re-uploading.",
    ],
  };
}
