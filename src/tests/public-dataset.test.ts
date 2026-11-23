import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { DOWNLOAD_CHUNK_BYTES, publicDatasetUrl, isPublicIpv4 } from "@/lib/public-dataset";
import { fetchPublicDataset, importPublicDatasetFor, profilePublicSample, readDatasetFile } from "@/lib/public-dataset.server";

vi.mock("@/lib/workspace.server", () => ({ requireWorkspaceWrite: vi.fn(async () => ({ id: "workspace", role: "owner" })) }));
afterEach(() => vi.unstubAllGlobals());

function storageClient() {
  const files = new Map<string, Blob>();
  const datasets: Array<Record<string, unknown>> = [];
  const upload = vi.fn(async (path: string, body: string | Uint8Array) => { files.set(path, new Blob([typeof body === "string" ? body : new Uint8Array(body)])); return { error: null }; });
  const download = vi.fn(async (path: string) => ({ data: files.get(path) ?? null, error: null }));
  const client = { storage: { from: () => ({ upload, download }) }, from: (table: string) => ({
    upsert: async (row: Record<string, unknown>) => { datasets.push(row); return { error: null }; },
    select: () => ({ eq: () => ({ limit: async () => ({ data: [] }) }) }),
    insert: async () => ({ error: null }),
  }) } as unknown as SupabaseClient<Database>;
  return { client, files, datasets, upload, download };
}

function sourceFetch(bytes: Uint8Array, ranges = true) {
  return vi.fn(async (value: string | URL | Request, init?: RequestInit) => {
    if (String(value).includes("cloudflare-dns.com")) return Response.json({ Answer: [{ type: 1, data: "93.184.216.34" }] });
    const requested = new Headers(init?.headers).get("range")?.match(/bytes=(\d+)-(\d+)/);
    const start = ranges ? Number(requested?.[1] ?? 0) : 0;
    const end = ranges ? Math.min(Number(requested?.[2] ?? bytes.length - 1), bytes.length - 1) : bytes.length - 1;
    return new Response(bytes.slice(start, end + 1), { status: ranges ? 206 : 200,
      headers: { "content-type": "application/octet-stream", "content-length": String(end - start + 1), etag: '"version-1"',
        ...(ranges ? { "content-range": `bytes ${start}-${end}/${bytes.length}` } : {}) } });
  });
}

describe("public dataset downloads", () => {
  it("rejects private addresses, credentials and non-HTTPS links", () => {
    for (const url of ["http://example.org/a.csv", "https://127.0.0.1/a", "https://169.254.169.254/", "https://name:secret@example.org/a", "https://host.internal/a", "https://[::1]/a"]) expect(() => publicDatasetUrl(url)).toThrow();
    expect(isPublicIpv4("10.1.2.3")).toBe(false);
    expect(isPublicIpv4("172.16.0.1")).toBe(false);
    expect(isPublicIpv4("93.184.216.34")).toBe(true);
  });
  it("rejects hosts resolving to private IPs before fetching the source", async () => {
    const fetch = vi.fn(async () => Response.json({ Answer: [{ type: 1, data: "10.0.0.1" }] })); vi.stubGlobal("fetch", fetch);
    await expect(fetchPublicDataset("https://example.org/data.csv")).rejects.toThrow("public internet");
    expect(fetch.mock.calls.length).toBe(2);
  });
  it("validates redirected destinations and rejects HTML portals", async () => {
    vi.stubGlobal("fetch", vi.fn(async (value: string) => value.includes("cloudflare-dns.com") ? Response.json({ Answer: [{ type: 1, data: "93.184.216.34" }] }) : new Response(null, { status: 302, headers: { location: "https://127.0.0.1/a" } })));
    await expect(fetchPublicDataset("https://example.org/data.csv")).rejects.toThrow("IP-address");
    vi.stubGlobal("fetch", vi.fn(async (value: string) => value.includes("cloudflare-dns.com") ? Response.json({ Answer: [{ type: 1, data: "93.184.216.34" }] }) : new Response("login", { headers: { "content-type": "text/html" } })));
    await expect(fetchPublicDataset("https://example.org/data.csv")).rejects.toThrow("web page");
  });
  it("downloads a large source across calls, preserving every byte and bounded part sizes", async () => {
    const source = new Uint8Array(DOWNLOAD_CHUNK_BYTES * 5 + 13); source.fill(37); source[source.length - 1] = 99;
    vi.stubGlobal("fetch", sourceFetch(source));
    const sb = storageClient();
    const first = await importPublicDatasetFor(sb.client, "user", "workspace", { url: "https://example.org/large.parquet" });
    expect(first.status).toBe("downloading"); expect(first.downloadedBytes).toBe(DOWNLOAD_CHUNK_BYTES * 4); expect(sb.datasets).toHaveLength(0);
    const last = await importPublicDatasetFor(sb.client, "user", "workspace", { importId: first.importId });
    expect(last.status).toBe("complete"); expect(last.downloadedBytes).toBe(source.length);
    const dataset = sb.datasets[0]; if (!dataset) throw new Error("Dataset missing");
    expect(dataset["source_type"]).toBe("internet"); expect(dataset["row_count"]).toBeNull(); expect(dataset["description"]).toContain("https://example.org/large.parquet");
    for (const [path, blob] of sb.files) if (path.includes("/part-")) expect(blob.size).toBeLessThanOrEqual(DOWNLOAD_CHUNK_BYTES);
    const file = await readDatasetFile(sb.client, String(dataset["storage_path"]));
    expect(file.name).toBe("large.parquet"); expect(Buffer.from(file.bytes).equals(Buffer.from(source))).toBe(true);
    await importPublicDatasetFor(sb.client, "user", "workspace", { importId: first.importId }); expect(sb.datasets).toHaveLength(1);
  });
  it("resumes sources that ignore Range without duplicating already saved bytes", async () => {
    const source = new Uint8Array(DOWNLOAD_CHUNK_BYTES * 4 + 5).fill(12);
    vi.stubGlobal("fetch", sourceFetch(source, false));
    const sb = storageClient();
    const first = await importPublicDatasetFor(sb.client, "user", "workspace", { url: "https://example.org/a.bin" });
    const last = await importPublicDatasetFor(sb.client, "user", "workspace", { importId: first.importId });
    expect(last.status).toBe("complete"); expect(last.downloadedBytes).toBe(source.length);
    const file = await readDatasetFile(sb.client, `user/internet/${first.importId}/manifest.delta.json`); expect(Buffer.from(file.bytes).equals(Buffer.from(source))).toBe(true);
  });
  it("keeps progress and refuses to mix source versions", async () => {
    const source = new Uint8Array(DOWNLOAD_CHUNK_BYTES * 5);
    const fetch = sourceFetch(source); vi.stubGlobal("fetch", fetch);
    const sb = storageClient(); const first = await importPublicDatasetFor(sb.client, "user", "workspace", { url: "https://example.org/a.bin" });
    vi.stubGlobal("fetch", async (value: string | URL | Request, init?: RequestInit) => {
      const response = await fetch(value, init); if (!String(value).includes("cloudflare-dns.com")) response.headers.set("etag", '"version-2"'); return response;
    });
    const last = await importPublicDatasetFor(sb.client, "user", "workspace", { importId: first.importId });
    expect(last.status).toBe("paused"); expect(last.error).toContain("changed"); expect(last.downloadedBytes).toBe(first.downloadedBytes); expect(sb.datasets).toHaveLength(0);
  });
  it("profiles quoted multiline CSV as a sample without fabricating a total count", () => {
    const profile = profilePublicSample("sample.csv", new TextEncoder().encode('id,note\n1,"first\nsecond"\n2,plain\n3,"unfinished'), false);
    expect(profile?.sampleRows).toEqual([{ id: "1", note: "first\nsecond" }, { id: "2", note: "plain" }]);
    expect(profile?.rowCount).toBe(2);
  });
});