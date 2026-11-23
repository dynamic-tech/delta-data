export const DOWNLOAD_CHUNK_BYTES = 4 * 1024 * 1024;
export const DOWNLOAD_BATCH_CHUNKS = 4;

export function publicDatasetUrl(value: string): URL {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (url.protocol !== "https:" || url.username || url.password || (url.port && url.port !== "443")) {
    throw new Error("Use a public HTTPS download link without embedded credentials or a custom port.");
  }
  if (!host.includes(".") || host === "localhost" || /\.(localhost|local|internal|test|invalid)$/.test(host) || host.includes(":") || /^\[/.test(host) || /^[\d.]+$/.test(host)) {
    throw new Error("Private, local, and IP-address download links are not allowed.");
  }
  url.hash = "";
  return url;
}

export function isPublicIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  const [a, b] = parts;
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255) || a === undefined || b === undefined) return false;
  return !(a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || b === 0)) || (a === 198 && (b === 18 || b === 19 || b === 51)) || (a === 203 && b === 0));
}

export function datasetFileName(url: string): string {
  const name = decodeURIComponent(new URL(url).pathname.split("/").pop() || "dataset");
  return name.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 180) || "dataset";
}

export type DownloadManifest = {
  version: 1;
  id: string;
  userId: string;
  workspaceId: string;
  threadId: string | null;
  sourceUrl: string;
  resolvedUrl: string;
  name: string;
  fileName: string;
  contentType: string;
  description: string;
  etag: string | null;
  lastModified: string | null;
  totalBytes: number | null;
  downloadedBytes: number;
  chunks: string[];
  complete: boolean;
  datasetId: string | null;
};