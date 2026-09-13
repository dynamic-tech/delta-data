import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { generateDeploymentPackage } from "@/lib/deploy.functions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Download, Rocket, Copy } from "lucide-react";

type DeployFile = { filename: string; content: string };

function download(name: string, data: Uint8Array | string, type: string) {
  const blob = data instanceof Uint8Array ? new Blob([data as BlobPart], { type }) : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

export function DeployPanel(props: { loadRunId?: string; pipelineId?: string; title?: string }) {
  const run = useServerFn(generateDeploymentPackage);
  const [busy, setBusy] = useState(false);
  const [pkg, setPkg] = useState<{ provider: string; projectName: string; files: DeployFile[] } | null>(null);

  async function onGenerate() {
    setBusy(true);
    try {
      const res = await run({
        data: props.loadRunId ? { loadRunId: props.loadRunId } : { pipelineId: props.pipelineId! },
      });
      setPkg(res);
      toast.success(`Deployment code ready for ${res.provider.toUpperCase()}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate the deployment code");
    } finally {
      setBusy(false);
    }
  }

  async function onDownloadAll() {
    if (!pkg) return;
    const { zipSync, strToU8 } = await import("fflate");
    const tree: Record<string, Uint8Array> = {};
    for (const f of pkg.files) tree[f.filename] = strToU8(f.content);
    const zipped = zipSync(tree, { level: 6 });
    download(`${pkg.projectName.replace(/[^\w.-]+/g, "-")}-${pkg.provider}-deploy.zip`, zipped, "application/zip");
  }

  const group = (pred: (f: DeployFile) => boolean) => (pkg?.files ?? []).filter(pred);
  const terraform = group((f) => f.filename.startsWith("terraform/"));
  const cli = group((f) => f.filename === "deploy.sh");
  const readme = group((f) => f.filename === "README.md");

  return (
    <Card className="p-4 border-border/60">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Rocket className="size-4 text-primary" /> {props.title ?? "Deploy this pipeline"}
          </h2>
          <p className="text-xs text-muted-foreground">
            Complete Terraform project and copy-paste CLI commands, filled in with this run's real values.
          </p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" onClick={onGenerate} disabled={busy}>
            {busy ? "Generating…" : pkg ? "Regenerate" : "Generate deployment code"}
          </Button>
          {pkg && (
            <Button size="sm" variant="outline" onClick={onDownloadAll}>
              <Download className="size-3.5 mr-1" /> Download all
            </Button>
          )}
        </div>
      </div>

      {pkg && (
        <Tabs defaultValue="terraform">
          <TabsList>
            <TabsTrigger value="terraform">Terraform ({terraform.length})</TabsTrigger>
            <TabsTrigger value="cli">CLI commands</TabsTrigger>
            <TabsTrigger value="readme">README</TabsTrigger>
          </TabsList>
          {[
            { key: "terraform", files: terraform },
            { key: "cli", files: cli },
            { key: "readme", files: readme },
          ].map(({ key, files }) => (
            <TabsContent key={key} value={key} className="space-y-3">
              {files.map((f) => (
                <div key={f.filename} className="rounded-md border border-border/60">
                  <div className="flex items-center justify-between px-3 py-1.5 border-b border-border/60 bg-muted/40">
                    <span className="font-mono text-xs">{f.filename}</span>
                    <div className="flex gap-1">
                      <button
                        className="p-1 text-muted-foreground hover:text-foreground"
                        aria-label={`Copy ${f.filename}`}
                        onClick={() => {
                          navigator.clipboard.writeText(f.content);
                          toast.success("Copied");
                        }}
                      >
                        <Copy className="size-3.5" />
                      </button>
                      <button
                        className="p-1 text-muted-foreground hover:text-foreground"
                        aria-label={`Download ${f.filename}`}
                        onClick={() => download(f.filename.split("/").pop()!, f.content, "text/plain")}
                      >
                        <Download className="size-3.5" />
                      </button>
                    </div>
                  </div>
                  <pre className="p-3 overflow-x-auto text-xs leading-relaxed max-h-80">{f.content}</pre>
                </div>
              ))}
            </TabsContent>
          ))}
        </Tabs>
      )}
    </Card>
  );
}
