import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import mermaid from "mermaid";
import { Button } from "@/components/ui/button";
import { Copy, Download, ZoomIn, ZoomOut, Pencil, Check, X } from "lucide-react";
import { toast } from "sonner";
import { prepareMermaid } from "@/lib/mermaid-source";
import { Label } from "@/components/ui/label";

let initialised = false;
function ensureInit() {
  if (initialised) return;
  mermaid.initialize({
    startOnLoad: false,
    theme: "dark",
    securityLevel: "loose",
    suppressErrorRendering: true,
    flowchart: { htmlLabels: true },
  });
  initialised = true;
}

function download(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** A Mermaid diagram with copy, download (diagram text + image) and zoom. */
export function Diagram({
  chart,
  title,
  className,
}: {
  chart: string;
  title?: string;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [svg, setSvg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  useEffect(() => {
    ensureInit();
    let alive = true;
    const attempts = [prepareMermaid(chart), chart.trim()].filter((c, i, all) => c && all.indexOf(c) === i);

    (async () => {
      let lastError: unknown = null;
      for (const source of attempts) {
        const id = `m${Math.random().toString(36).slice(2)}`;
        try {
          const res = await mermaid.render(id, source);
          if (!alive) return;
          setSvg(res.svg);
          setError(null);
          return;
        } catch (err) {
          lastError = err;
        } finally {
          document.getElementById(id)?.remove();
          document.getElementById(`d${id}`)?.remove();
        }
      }
      if (!alive) return;
      setSvg(null);
      setError(
        lastError instanceof Error ? lastError.message : attempts.length ? "This diagram could not be drawn." : "Empty diagram.",
      );
    })();

    return () => {
      alive = false;
    };
  }, [chart]);

  const base = (title ?? "diagram").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "diagram";

  const downloadPng = useCallback(() => {
    if (!svg) return;
    const img = new Image();
    const blobUrl = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
    img.onload = () => {
      const scale = 2;
      const canvas = document.createElement("canvas");
      canvas.width = (img.width || 1200) * scale;
      canvas.height = (img.height || 800) * scale;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.fillStyle = "#0b0e14";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      canvas.toBlob((b) => b && download(`${base}.png`, b));
      URL.revokeObjectURL(blobUrl);
    };
    img.onerror = () => {
      URL.revokeObjectURL(blobUrl);
      toast.error("Could not turn this diagram into an image");
    };
    img.src = blobUrl;
  }, [svg, base]);

  return (
    <div className={className}>
      <div className="mb-1 flex flex-wrap items-center gap-1">
        {title ? <span className="mr-auto text-sm font-medium">{title}</span> : <span className="mr-auto" />}
        <Button
          variant="ghost"
          size="sm"
          title="Copy diagram text"
          onClick={() => {
            navigator.clipboard.writeText(chart);
            toast.success("Diagram text copied");
          }}
        >
          <Copy className="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="sm"
          title="Download diagram text"
          onClick={() => download(`${base}.mmd`, new Blob([chart], { type: "text/plain" }))}
        >
          <Download className="size-3.5" />
        </Button>
        <Button variant="ghost" size="sm" title="Download image" onClick={downloadPng} disabled={!svg}>
          <Download className="size-3.5" />
          <span className="text-[11px]">PNG</span>
        </Button>
        <Button variant="ghost" size="sm" title="Zoom out" onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}>
          <ZoomOut className="size-3.5" />
        </Button>
        <Button variant="ghost" size="sm" title="Zoom in" onClick={() => setZoom((z) => Math.min(3, z + 0.25))}>
          <ZoomIn className="size-3.5" />
        </Button>
      </div>
      {error ? (
        <div className="rounded-md border border-destructive/40 bg-muted/40 p-2 text-xs">
          <div className="text-destructive">This diagram could not be drawn: {error}</div>
          <pre className="mt-2 max-h-48 overflow-auto font-mono text-[11px] text-muted-foreground">{chart}</pre>
        </div>
      ) : (
        <div className="overflow-auto rounded-md border border-border/60 p-2">
          <div
            ref={ref}
            style={{ transform: `scale(${zoom})`, transformOrigin: "top left", width: `${100 / zoom}%` }}
            dangerouslySetInnerHTML={{ __html: svg ?? "" }}
          />
        </div>
      )}
    </div>
  );
}

/** Diagram plus an editable source panel that re-renders live and can be saved. */
export function DiagramEditor({
  chart,
  title,
  onSave,
  saving,
}: {
  chart: string;
  title?: string;
  onSave?: (next: string) => void | Promise<void>;
  saving?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const sourceId = useId();
  const [draft, setDraft] = useState(chart);
  useEffect(() => setDraft(chart), [chart]);
  const preview = useMemo(() => draft.trim() || chart, [draft, chart]);

  return (
    <div className="space-y-2">
      <Diagram chart={preview} title={title} />
      <div className="flex flex-wrap items-center gap-2">
        {editing ? (
          <>
            {onSave ? (
              <Button size="sm" disabled={saving} onClick={() => void onSave(draft)}>
                <Check className="mr-1 size-3.5" />
                {saving ? "Saving…" : "Save diagram"}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setDraft(chart);
                setEditing(false);
              }}
            >
              <X className="mr-1 size-3.5" />
              Cancel
            </Button>
          </>
        ) : (
          <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
            <Pencil className="mr-1 size-3.5" />
            Edit diagram
          </Button>
        )}
      </div>
      {editing ? (
        <div className="space-y-1.5">
        <Label htmlFor={sourceId} help="Edit the diagram in Mermaid notation. For example, A[Source data] --> B[Cleaned data] connects two steps. Changes update the preview; Save diagram stores the result in this plan.">Diagram source (Mermaid)</Label>
        <textarea
          id={sourceId}
          className="min-h-48 w-full rounded-md border border-input bg-background p-2 font-mono text-xs"
          value={draft}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
        />
        </div>
      ) : null}
    </div>
  );
}
