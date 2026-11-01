import { AwsClient } from "aws4fetch";

export type AwsCreds = { accessKeyId: string; secretAccessKey: string; sessionToken?: string; region: string };

export function s3BucketUrl(bucket: string, region: string) {
  return bucket.includes(".") ? `https://s3.${region}.amazonaws.com/${encodeURIComponent(bucket)}` : `https://${bucket}.s3.${region}.amazonaws.com`;
}

export async function signedFetch(
  creds: AwsCreds,
  service: string,
  input: { url: string; method?: string; body?: Uint8Array | string; headers?: Record<string, string> },
): Promise<Response> {
  const method = input.method ?? "GET";
  const client = new AwsClient({ ...creds, service, retries: 3, initRetryMs: 250 });
  return client.fetch(input.url, {
    method,
    headers: input.headers,
    body: method === "GET" || method === "HEAD" ? undefined : input.body as BodyInit | undefined,
  });
}
