import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import Papa from "papaparse";
import { publicDatasetUrl, isPublicIpv4, datasetFileName, DOWNLOAD_CHUNK_BYTES, DOWNLOAD_BATCH_CHUNKS, type DownloadManifest } from "./public-dataset";
import { requireWorkspaceWrite } from "./workspace.server";
import { profileJsonText, type DatasetProfile } from "./profiling";

type Client = SupabaseClient<Database>;
const manifestPath = (userId: string, id: string) => `${userId}/internet/${id}/manifest.delta.json`;

/** Check DNS and every redirect; no caller credentials are sent to the source. */
export async function fetchPublicDataset(value: string, headers: HeadersInit = {}, signal?: AbortSignal): Promise<Response> {
  let url = publicDatasetUrl(value);
  for (let redirect = 0; redirect <= 5; redirect++) {
    const answers = await Promise.all(["A", "AAAA"].map(async type => {
      const response = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(url.hostname)}&type=${type}`, {
        headers: { accept: "application/dns-json" }, signal: signal ?? null,
      });
      if (!response.ok) throw new Error("Could not verify the download host's public address.");
      return await response.json() as { Answer?: Array<{ type: number; data: string }> };
    }));
    const ips = answers.flatMap(result => (result.Answer ?? []).filter(a => a.type === 1 || a.type === 28));
    if (!ips.length || ips.some(a => a.type === 1 ? !isPublicIpv4(a.data) : !/^[23][0-9a-f]{3}:/i.test(a.data) || /^2001:(db8|0):/i.test(a.data))) {
      throw new Error("The download host does not resolve exclusively to public internet addresses.");
    }
    const response = await fetch(url.href, { redirect: "manual", headers, signal: signal ?? null });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (!location) throw new Error("Download redirect has no destination.");
      url = publicDatasetUrl(new URL(location, url).href);
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Public dataset source returned HTTP ${response.status}. Check the direct download link and public access.`);
    }
    if (/text\/html/i.test(response.headers.get("content-type") ?? "")) {
      await response.body?.cancel();
      throw new Error("This link returns a web page, not a dataset. Supply the site's direct file download link.");
    }
    return response;
  }
  throw new Error("The dataset source redirected too many times.");
}

function json(value: unknown): Database["public"]["Tables"]["datasets"]["Row"]["sample_rows"] {
  return JSON.parse(JSON.stringify(value));
}

/** Sampling is explicit; no full-file row counts or quality claims are inferred. */
export function profilePublicSample(fileName: string, bytes: Uint8Array, complete: boolean): DatasetProfile | null {
  if (!/\.(csv|tsv|json)$/i.test(fileName)) return null;
  let text = new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: !complete });
  if (/\.json$/i.test(fileName)) return complete ? profileJsonText(text) : null;
  if (!complete) {
    let quoted = false;
    let end = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '"') {
        if (quoted && text[i + 1] === '"') i++;
        else quoted = !quoted;
      } else if (text[i] === "\n" && !quoted) end = i + 1;
    }
    text = text.slice(0, end);
  }
  const parsed = Papa.parse<string[]>(text, { delimiter: /\.tsv$/i.test(fileName) ? "\t" : ",", skipEmptyLines: true, preview: 501, dynamicTyping: false });
  const parseError = parsed.errors.find(error => error.code !== "UndetectableDelimiter");
  if (parseError) throw new Error(parseError.message);
  const records = parsed.data;
  const header = records[0];
  if (!header?.length || new Set(header).size !== header.length || header.some(h => !h)) throw new Error("Dataset headers must be nonempty and unique before profiling.");
  const rows = records.slice(1).map(cells => Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ""])));
  return {
    rowCount: rows.length, columnCount: header.length, sampleRows: rows.slice(0, 20), qualityIssues: [],
    columnStats: header.map(name => {
      const values = rows.map(r => r[name] ?? "");
      const nonEmpty = values.filter(v => v !== "");
      const numeric = nonEmpty.length > 0 && nonEmpty.every(v => Number.isFinite(Number(v)));
      return { name, inferredType: numeric ? "numeric" : "string", nullPct: rows.length ? (values.length - nonEmpty.length) / rows.length * 100 : 0, distinct: new Set(values).size };
    }),
  };
}

export async function importPublicDatasetFor(sb: Client, userId: string, workspaceId: string | null, input: {
  url?: string; name?: string; description?: string; threadId?: string; importId?: string;
}) {
  const workspace = await requireWorkspaceWrite(sb, userId, workspaceId);
  if (workspaceId && workspace.id !== workspaceId) throw new Error("Workspace access denied.");
  const storage = sb.storage.from("datasets");
  let manifest: DownloadManifest;
  const save = async () => {
    const result = await storage.upload(manifestPath(userId, manifest.id), JSON.stringify(manifest), { contentType: "application/json", upsert: true });
    if (result.error) throw new Error(`Could not save download progress: ${result.error.message}`);
  };
  if (input.importId) {
    const { data, error } = await storage.download(manifestPath(userId, input.importId));
    if (!data || error) throw new Error("Download progress not found for this account.");
    manifest = JSON.parse(await data.text()) as DownloadManifest;
    if (manifest.userId !== userId || manifest.workspaceId !== workspace.id) throw new Error("Download belongs to another workspace.");
  } else {
    if (!input.url) throw new Error("A public dataset download URL is required.");
    const url = publicDatasetUrl(input.url).href;
    if (input.threadId) {
      const { data } = await sb.from("threads").select("workspace_id").eq("id", input.threadId).maybeSingle();
      if (!data || data.workspace_id !== workspace.id) throw new Error("Conversation is not in this workspace.");
    }
    manifest = { version: 1, id: crypto.randomUUID(), userId, workspaceId: workspace.id, threadId: input.threadId ?? null,
      sourceUrl: url, resolvedUrl: url, name: input.name || datasetFileName(url), fileName: datasetFileName(url),
      description: input.description ?? "", contentType: "application/octet-stream", etag: null, lastModified: null,
      totalBytes: null, downloadedBytes: 0, chunks: [], complete: false, datasetId: null };
    await save();
  }
  const result = (error?: string) => ({ importId: manifest.id, datasetId: manifest.datasetId, status: manifest.datasetId ? "complete" : error ? "paused" : "downloading",
    downloadedBytes: manifest.downloadedBytes, totalBytes: manifest.totalBytes, sourceUrl: manifest.sourceUrl,
    ...(error ? { error } : {}), ...(manifest.datasetId ? { url: `/datasets/${manifest.datasetId}` } : {}) });
  if (manifest.datasetId) return result();
  try {
    if (!manifest.complete) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 80_000);
      try {
        const headers = new Headers({ "Accept-Encoding": "identity" });
        headers.set("Range", `bytes=${manifest.downloadedBytes}-${manifest.downloadedBytes + DOWNLOAD_CHUNK_BYTES * DOWNLOAD_BATCH_CHUNKS - 1}`);
        if (manifest.etag || manifest.lastModified) headers.set("If-Range", manifest.etag || manifest.lastModified || "");
        const response = await fetchPublicDataset(manifest.sourceUrl, headers, controller.signal);
        const etag = response.headers.get("etag");
        const modified = response.headers.get("last-modified");
        if (manifest.downloadedBytes && ((manifest.etag && etag !== manifest.etag) || (manifest.lastModified && modified !== manifest.lastModified))) {
          await response.body?.cancel();
          throw new Error("The source file changed during download. Start a new import to avoid mixing versions.");
        }
        manifest.etag = etag; manifest.lastModified = modified;
        manifest.resolvedUrl = response.url || manifest.sourceUrl;
        manifest.contentType = response.headers.get("content-type") ?? manifest.contentType;
        const range = response.headers.get("content-range")?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        if (response.status === 206 && (!range || Number(range[1]) !== manifest.downloadedBytes)) {
          await response.body?.cancel(); throw new Error("Source returned an incorrect byte range.");
        }
        const size = response.headers.get("content-length");
        if (range) manifest.totalBytes = Number(range[3]);
        else if (size && !response.headers.get("content-encoding")) manifest.totalBytes = Number(size);
        const reader = response.body?.getReader();
        if (!reader) throw new Error("The dataset source returned no file body.");
        let skip = response.status === 206 ? 0 : manifest.downloadedBytes;
        let buffer = new Uint8Array(DOWNLOAD_CHUNK_BYTES);
        let used = 0;
        let saved = 0;
        const storeChunk = async () => {
          const path = `${userId}/internet/${manifest.id}/part-${manifest.chunks.length}`;
          const uploaded = await storage.upload(path, buffer.subarray(0, used), { contentType: "application/octet-stream", upsert: true });
          if (uploaded.error) throw new Error(`Dataset storage rejected a download part: ${uploaded.error.message}`);
          manifest.chunks.push(path); manifest.downloadedBytes += used; saved++;
          await save(); buffer = new Uint8Array(DOWNLOAD_CHUNK_BYTES); used = 0;
        };
        try {
          while (saved < DOWNLOAD_BATCH_CHUNKS) {
            const part = await reader.read();
            if (part.done) {
              if (skip) throw new Error("The source is shorter than the saved download progress.");
              if (used) await storeChunk();
              // A partial-range response is not necessarily the end of the file.
              manifest.complete = response.status !== 206 || manifest.downloadedBytes === manifest.totalBytes;
              break;
            }
            let offset = Math.min(skip, part.value.length); skip -= offset;
            while (offset < part.value.length && saved < DOWNLOAD_BATCH_CHUNKS) {
              const count = Math.min(DOWNLOAD_CHUNK_BYTES - used, part.value.length - offset);
              buffer.set(part.value.subarray(offset, offset + count), used); used += count; offset += count;
              if (used === DOWNLOAD_CHUNK_BYTES) await storeChunk();
            }
          }
          if (manifest.totalBytes !== null && manifest.downloadedBytes === manifest.totalBytes) manifest.complete = true;
        } finally { await reader.cancel(); }
        if (manifest.complete && manifest.downloadedBytes === 0) {
          manifest.complete = false;
          throw new Error("The public dataset is empty.");
        }
        if (manifest.complete && manifest.totalBytes !== null && manifest.downloadedBytes !== manifest.totalBytes) {
          manifest.complete = false;
          throw new Error("The source ended before the complete file arrived.");
        }
        await save();
      } finally { clearTimeout(timer); }
    }
    if (!manifest.complete) return result();
    let profile: DatasetProfile | null = null;
    let profileNote = "No automatic profile for this file format; the original bytes are preserved.";
    const first = manifest.chunks[0];
    if (first) {
      const { data } = await storage.download(first);
      if (data) {
        try {
          profile = profilePublicSample(manifest.fileName, new Uint8Array(await data.arrayBuffer()), manifest.chunks.length === 1);
          if (profile) profileNote = "Column types and statistics use up to 500 initial records, not a full-file assessment. Total row count is not yet measured.";
        } catch (err) { profileNote = `Automatic profiling needs attention: ${err instanceof Error ? err.message : "parse failed"}. Raw file preserved.`; }
      }
    }
    // The import ID is also the dataset ID, making finalization retry-safe.
    const inserted = await sb.from("datasets").upsert({ id: manifest.id, user_id: userId, workspace_id: workspace.id, thread_id: manifest.threadId,
      name: manifest.name, source_type: "internet", storage_path: manifestPath(userId, manifest.id), size_bytes: manifest.downloadedBytes,
      row_count: null, column_count: profile?.columnCount ?? null, sample_rows: json(profile?.sampleRows ?? []),
      description: `${manifest.description}\nPublic source: ${manifest.sourceUrl}\nRetrieved: ${new Date().toISOString()}\n${profileNote}`.trim() });
    if (inserted.error) throw new Error(inserted.error.message);
    if (profile) {
      const existing = await sb.from("dataset_profiles").select("id").eq("dataset_id", manifest.id).limit(1);
      if (!existing.data?.length) {
        const saved = await sb.from("dataset_profiles").insert({ dataset_id: manifest.id, user_id: userId, workspace_id: workspace.id,
          column_stats: json(profile.columnStats) ?? [], quality_issues: json(profile.qualityIssues) ?? [], cleaning_proposals: [] });
        if (saved.error) throw new Error(saved.error.message);
      }
    }
    manifest.datasetId = manifest.id; await save();
    return { ...result(), profileNote };
  } catch (err) {
    return result(err instanceof Error ? err.message : "Download interrupted. Resume the saved import.");
  }
}

/** Shared reader for uploads and internet imports; existing cloud loaders accept bytes. */
export async function readDatasetFile(sb: Client, path: string): Promise<{ name: string; bytes: Uint8Array; contentType: string }> {
  const { data, error } = await sb.storage.from("datasets").download(path);
  if (!data || error) throw new Error(`Could not read source file: ${error?.message ?? "missing file"}`);
  if (!path.endsWith("/manifest.delta.json")) return { name: path.split("/").pop() || "dataset.csv", bytes: new Uint8Array(await data.arrayBuffer()), contentType: data.type || "text/csv" };
  const manifest = JSON.parse(await data.text()) as DownloadManifest;
  if (!manifest.complete || !manifest.datasetId) throw new Error("The public dataset download has not completed.");
  const bytes = new Uint8Array(manifest.downloadedBytes);
  let offset = 0;
  for (const chunk of manifest.chunks) {
    const part = await sb.storage.from("datasets").download(chunk);
    if (!part.data || part.error) throw new Error("An imported dataset part is missing. Re-import the source before deploying.");
    const buffer = new Uint8Array(await part.data.arrayBuffer());
    bytes.set(buffer, offset); offset += buffer.length;
  }
  if (offset !== bytes.length) throw new Error("Imported dataset parts do not match the saved file size.");
  return { name: manifest.fileName, bytes, contentType: manifest.contentType };
}

export async function datasetSourceName(sb: Client, path: string): Promise<string> {
  if (!path.endsWith("/manifest.delta.json")) return path.split("/").pop() || "dataset.csv";
  const { data, error } = await sb.storage.from("datasets").download(path);
  if (!data || error) throw new Error("Could not read the imported source manifest.");
  return (JSON.parse(await data.text()) as DownloadManifest).fileName;
}