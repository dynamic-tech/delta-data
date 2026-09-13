import { useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { useQuery } from "@tanstack/react-query";
import {
  generateDeploymentPackage,
  deployToProvider,
  getDeployment,
  refreshDeployment,
} from "@/lib/deploy.functions";
import { listConnections } from "@/lib/plans.functions";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "sonner";
import { Download, Rocket, Copy, CloudUpload, Github, GitPullRequestArrow } from "lucide-react";
import { listGithubRepos, pushDeploymentToGithub, pullDeploymentFromGithub } from "@/lib/github.functions";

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

type DeployFormat = "terraform" | "yaml" | "both";

export function DeployPanel(props: { loadRunId?: string; pipelineId?: string; title?: string }) {
  const run = useServerFn(generateDeploymentPackage);
  const [busy, setBusy] = useState(false);
  const [format, setFormat] = useState<DeployFormat>("terraform");
  const [pkg, setPkg] = useState<{ provider: string; projectName: string; files: DeployFile[] } | null>(null);

  async function onGenerate() {
    setBusy(true);
    try {
      const res = await run({
        data: {
          ...(props.loadRunId ? { loadRunId: props.loadRunId } : { pipelineId: props.pipelineId! }),
          format,
        },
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
  const yaml = group((f) => f.filename.startsWith("yaml/"));
  const workflow = group((f) => f.filename.startsWith(".github/"));
  const tabs = [
    ...(terraform.length ? [{ key: "terraform", label: `Terraform (${terraform.length})`, files: terraform }] : []),
    ...(cli.length ? [{ key: "cli", label: "CLI commands", files: cli }] : []),
    ...(yaml.length ? [{ key: "yaml", label: `YAML (${yaml.length})`, files: yaml }] : []),
    ...(workflow.length ? [{ key: "workflow", label: "GitHub Actions", files: workflow }] : []),
    { key: "readme", label: "README", files: readme },
  ];

  return (
    <Card className="p-4 border-border/60">
      <div className="flex items-center justify-between gap-3 mb-3">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Rocket className="size-4 text-primary" /> {props.title ?? "Deploy this pipeline"}
          </h2>
          <p className="text-xs text-muted-foreground">
            Ready-to-run deployment code filled in with this run's real values — Terraform, cloud YAML templates with a
            GitHub Actions workflow, or both.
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

      <div className="flex flex-wrap items-center gap-2 mb-3">
        <span className="text-xs text-muted-foreground">Format</span>
        {(
          [
            ["terraform", "Terraform"],
            ["yaml", "YAML + Actions"],
            ["both", "Both"],
          ] as Array<[DeployFormat, string]>
        ).map(([value, label]) => (
          <button
            key={value}
            onClick={() => setFormat(value)}
            className={
              "rounded-full border px-3 py-1 text-xs " +
              (format === value
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border/60 text-muted-foreground hover:text-foreground")
            }
          >
            {label}
          </button>
        ))}
      </div>

      {pkg && (
        <Tabs defaultValue={tabs[0]!.key}>
          <TabsList>
            {tabs.map((t) => (
              <TabsTrigger key={t.key} value={t.key}>
                {t.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {tabs.map(({ key, files }) => (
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

      <div className="mt-4 border-t border-border/60 pt-4">
        <GithubSync
          {...(props.loadRunId ? { loadRunId: props.loadRunId } : {})}
          {...(props.pipelineId ? { pipelineId: props.pipelineId } : {})}
          format={format}
        />
      </div>

      <div className="mt-4 border-t border-border/60 pt-4">
        <DirectDeploy
          {...(props.loadRunId ? { loadRunId: props.loadRunId } : {})}
          {...(props.pipelineId ? { pipelineId: props.pipelineId } : {})}
          provider={pkg?.provider ?? null}
        />
      </div>
    </Card>
  );
}

/** Applies the generated infrastructure directly to the user's cloud account. */
function DirectDeploy(props: { loadRunId?: string; pipelineId?: string; provider: string | null }) {
  const listFn = useServerFn(listConnections);
  const deployFn = useServerFn(deployToProvider);
  const detailFn = useServerFn(getDeployment);
  const refreshFn = useServerFn(refreshDeployment);
  const { data: conns } = useQuery({ queryKey: ["connections"], queryFn: () => listFn() });
  const [connectionId, setConnectionId] = useState("");
  const [busy, setBusy] = useState(false);
  const [deploymentId, setDeploymentId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [events, setEvents] = useState<Array<{ id: string; step: string; level: string; message: string }>>([]);
  const [resources, setResources] = useState<Array<{ kind: string; id: string }>>([]);

  const options = (conns ?? []).filter((c) => !props.provider || c.provider === props.provider);

  async function onDeploy() {
    if (!connectionId) return;
    setBusy(true);
    setEvents([]);
    setResources([]);
    try {
      const res = await deployFn({
        data: {
          connectionId,
          ...(props.loadRunId ? { loadRunId: props.loadRunId } : { pipelineId: props.pipelineId! }),
        },
      });
      setDeploymentId(res.deploymentId);
      setStatus(res.status);
      setResources(res.resources ?? []);
      const detail = await detailFn({ data: { id: res.deploymentId } });
      setEvents(detail.events as typeof events);
      if (res.status === "succeeded") toast.success(`Deployed to ${res.provider.toUpperCase()}`);
      else if (res.status === "running") toast.info("Still provisioning — check the status again in a moment");
      else toast.error(res.error ?? "Deployment failed");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Deployment failed");
    } finally {
      setBusy(false);
    }
  }

  async function onRefresh() {
    if (!deploymentId) return;
    setBusy(true);
    try {
      const res = await refreshFn({ data: { id: deploymentId } });
      setStatus(res.status);
      const detail = await detailFn({ data: { id: deploymentId } });
      setEvents(detail.events as typeof events);
      toast.success(`Status: ${res.status}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not check the status");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold flex items-center gap-2">
          <CloudUpload className="size-4 text-primary" /> Deploy directly to your cloud
        </h3>
        <p className="text-xs text-muted-foreground">
          Delta applies this infrastructure to the account you pick, using the sign-in details you stored (AWS via a
          CloudFormation stack, Azure via an ARM deployment, Google Cloud via BigQuery and Cloud Storage).
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-56">
          <Label className="text-xs">Cloud account</Label>
          <Select value={connectionId} onValueChange={setConnectionId}>
            <SelectTrigger>
              <SelectValue placeholder={options.length ? "Select an account" : "No matching accounts"} />
            </SelectTrigger>
            <SelectContent>
              {options.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.provider.toUpperCase()} · {c.label}
                  {c.scope === "user" ? " (personal)" : ""}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button size="sm" onClick={onDeploy} disabled={busy || !connectionId}>
          {busy ? "Deploying…" : "Deploy now"}
        </Button>
        {deploymentId && status === "running" && (
          <Button size="sm" variant="outline" onClick={onRefresh} disabled={busy}>
            Refresh status
          </Button>
        )}
        {status && (
          <span
            className={`text-xs font-mono ${
              status === "succeeded" ? "text-primary" : status === "failed" ? "text-destructive" : "text-muted-foreground"
            }`}
          >
            {status}
          </span>
        )}
      </div>

      {resources.length > 0 && (
        <ul className="text-xs font-mono text-muted-foreground space-y-0.5">
          {resources.map((r) => (
            <li key={`${r.kind}:${r.id}`}>
              {r.kind} · {r.id}
            </li>
          ))}
        </ul>
      )}

      {events.length > 0 && (
        <ul className="space-y-1 text-xs font-mono max-h-56 overflow-y-auto">
          {events.map((e) => (
            <li key={e.id} className={e.level === "error" ? "text-destructive" : e.level === "warn" ? "text-amber-500" : "text-muted-foreground"}>
              {e.step} · {e.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
