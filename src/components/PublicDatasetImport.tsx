import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQueryClient } from "@tanstack/react-query";
import { Download, Pause, Play, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionHelp } from "@/components/HelpText";
import { importPublicDataset } from "@/lib/public-dataset.functions";

type Progress = Awaited<ReturnType<typeof importPublicDataset>>;
const size = (bytes: number) => bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

export function PublicDatasetImport() {
  const download = useServerFn(importPublicDataset);
  const queryClient = useQueryClient();
  const [url, setUrl] = useState("");
  const [name, setName] = useState("");
  const [resumeId, setResumeId] = useState("");
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const pause = useRef(false);

  const start = async (importId?: string) => {
    pause.current = false; setBusy(true); setError("");
    try {
      let next = await download({ data: importId ? { importId } : { url, ...(name ? { name } : {}) } });
      setProgress(next); setResumeId(next.importId);
      while (next.status === "downloading" && !pause.current) {
        next = await download({ data: { importId: next.importId } });
        setProgress(next);
      }
      if ("error" in next && next.error) setError(next.error);
      if (next.status === "complete") await queryClient.invalidateQueries({ queryKey: ["datasets"] });
    } catch (err) { setError(err instanceof Error ? err.message : "Download interrupted. Resume to keep saved progress."); }
    finally { setBusy(false); }
  };

  return <section className="border-y border-border py-5 space-y-3" aria-label="Public dataset download">
    <h2 className="text-base font-semibold">Import from the internet <SectionHelp title="Import from the internet" /></h2>
    <form className="flex flex-col gap-3" onSubmit={event => { event.preventDefault(); void start(); }}>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-1.5"><Label htmlFor="public-file-url">Public dataset URL</Label><Input id="public-file-url" type="url" placeholder="https://data.example.org/sales.csv" value={url} onChange={event => setUrl(event.target.value)} required disabled={busy} /><p className="text-xs text-muted-foreground">Required · direct HTTPS download link, not a sign-in page.</p></div>
        <div className="min-w-0 space-y-1.5"><Label htmlFor="public-dataset-name">Dataset name</Label><Input id="public-dataset-name" placeholder="Monthly sales" value={name} onChange={event => setName(event.target.value)} disabled={busy} maxLength={180} /></div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy || !url}><Download className="size-4" />{busy ? "Downloading…" : "Download dataset"}</Button>
        {busy && <Button type="button" variant="outline" title="Pause after the current download request finishes" onClick={() => { pause.current = true; }}><Pause className="size-4" />Pause</Button>}
        {!busy && progress && <Button type="button" variant="ghost" onClick={() => { setProgress(null); setResumeId(""); setError(""); }} title="Clear download progress"><RotateCcw className="size-4" />New import</Button>}
      </div>
    </form>
    {progress && <div className="space-y-2" role="status">
      <p className="text-sm">{progress.status === "complete" ? "Dataset saved" : busy ? "Downloading" : "Download paused"} · {size(progress.downloadedBytes)}{progress.totalBytes !== null ? ` of ${size(progress.totalBytes)}` : ""}</p>
      {progress.totalBytes !== null && progress.totalBytes > 0 && <progress className="w-full h-2 accent-primary" max={progress.totalBytes} value={progress.downloadedBytes} aria-label="Dataset download progress" />}
    </div>}
    {!busy && progress?.status !== "complete" && <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 items-end">
      <div className="min-w-0 space-y-1.5"><Label htmlFor="resume-download-id">Download ID to resume</Label><Input id="resume-download-id" placeholder="Paste the ID from an earlier download" value={resumeId} onChange={event => setResumeId(event.target.value)} className="min-w-0 font-mono text-xs" /></div>
      <Button variant="outline" disabled={!resumeId} onClick={() => void start(resumeId)}><Play className="size-4" />Resume import</Button>
    </div>}
    {busy && resumeId && <p className="text-xs text-muted-foreground break-all">Download ID: {resumeId}</p>}
    {error && <p role="alert" className="text-sm text-destructive break-words">{error}</p>}
  </section>;
}