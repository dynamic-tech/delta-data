import { sanitizeBucket, sanitizeName, type ColumnDef, type LoadInput, type LoadResult } from "./types";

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

export async function runAzureLoad(input: LoadInput): Promise<LoadResult> {
  const c = input.credentials as Record<string, string>;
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
  if (!created.ok && created.status !== 409) {
    throw new Error(`Azure container create failed (${created.status}): ${await created.text()}`);
  }

  const blobPath = `${prefix}/${table}/${input.file.name}`;
  await input.log("blob:upload", `Uploading ${input.file.bytes.byteLength} bytes to ${container}/${blobPath}`);
  const put = await azureBlobFetch(account, accountKey, "PUT", `${base}/${container}/${blobPath}`, input.file.bytes, {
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
