// Minimal AWS Signature V4 signer built on Web Crypto (Workers-compatible).

const enc = new TextEncoder();

async function sha256Hex(data: ArrayBuffer | Uint8Array | string): Promise<string> {
  const buf = typeof data === "string" ? enc.encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", buf as BufferSource);
  return hex(new Uint8Array(digest));
}

function hex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function hmac(key: ArrayBuffer | Uint8Array, data: string): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey(
    "raw",
    key as BufferSource,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(data));
  return new Uint8Array(sig);
}

function amzDate(d: Date) {
  const iso = d.toISOString().replace(/[:-]|\.\d{3}/g, "");
  return { long: iso, short: iso.slice(0, 8) };
}

function uriEncode(str: string, encodeSlash = true) {
  return str
    .split("")
    .map((c) => {
      if (/[A-Za-z0-9_.~-]/.test(c)) return c;
      if (c === "/") return encodeSlash ? "%2F" : "/";
      return Array.from(enc.encode(c))
        .map((b) => "%" + b.toString(16).toUpperCase().padStart(2, "0"))
        .join("");
    })
    .join("");
}

export type AwsCreds = { accessKeyId: string; secretAccessKey: string; sessionToken?: string; region: string };

export async function signedFetch(
  creds: AwsCreds,
  service: string,
  input: { url: string; method?: string; body?: Uint8Array | string; headers?: Record<string, string> },
): Promise<Response> {
  const url = new URL(input.url);
  const method = input.method ?? "GET";
  const bodyBytes =
    typeof input.body === "string" ? enc.encode(input.body) : (input.body ?? new Uint8Array());
  const payloadHash = await sha256Hex(bodyBytes);
  const { long, short } = amzDate(new Date());

  const headers: Record<string, string> = {
    host: url.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": long,
    ...Object.fromEntries(Object.entries(input.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v])),
  };
  if (creds.sessionToken) headers["x-amz-security-token"] = creds.sessionToken;

  const sortedKeys = Object.keys(headers).sort();
  const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k].trim()}\n`).join("");
  const signedHeaders = sortedKeys.join(";");

  const canonicalQuery = Array.from(url.searchParams.keys())
    .sort()
    .map((k) => `${uriEncode(k)}=${uriEncode(url.searchParams.get(k) ?? "")}`)
    .join("&");

  const canonicalPath = uriEncode(url.pathname, false) || "/";
  const canonicalRequest = [
    method,
    canonicalPath,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${short}/${creds.region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    long,
    scope,
    await sha256Hex(canonicalRequest),
  ].join("\n");

  let key: Uint8Array = enc.encode(`AWS4${creds.secretAccessKey}`);
  for (const part of [short, creds.region, service, "aws4_request"]) key = await hmac(key, part);
  const signature = hex(await hmac(key, stringToSign));

  const authorization = `AWS4-HMAC-SHA256 Credential=${creds.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return fetch(url.toString(), {
    method,
    headers: { ...headers, authorization },
    body: method === "GET" || method === "HEAD" ? undefined : (bodyBytes as BodyInit),
  });
}
