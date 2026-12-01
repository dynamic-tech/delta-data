import { useId, useState } from "react";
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
import { Explained, SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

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
            <Rocket className="size-4 text-primary" /> {props.title ?? "Deploy this pipeline"} <SectionHelp title="Deploy this pipeline" />
          </h2>
          <p className="text-xs text-muted-foreground">
            Generate files for review or download. Creating these files does not deploy resources; choose a cloud connection below when you are ready to deploy.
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
        <span className="text-xs text-muted-foreground"><Explained label="Deployment file format" help="Terraform produces infrastructure configuration. YAML + GitHub Actions produces cloud templates and an automated workflow. Both includes both sets. Regenerate after changing the format.">Deployment file format</Explained></span>
        {(
          [
            ["terraform", "Terraform"],
            ["yaml", "YAML + Actions"],
            ["both", "Both"],
          ] as Array<[DeployFormat, string]>
        ).map(([value, label]) => (
          <Button
            type="button"
            size="sm"
            variant="outline"
            key={value}
            onClick={() => setFormat(value)}
            className={
              "border px-3 py-1 text-xs " +
              (format === value
                ? "border-primary bg-primary/10 text-foreground"
                : "border-border/60 text-muted-foreground hover:text-foreground")
            }
          >
            {label}
          </Button>
        ))}
      </div>

      {pkg && (
        <Tabs key={tabs.map((t) => t.key).join("+")} defaultValue={tabs[0]?.key ?? "readme"}>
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

/** Saves the generated files to a connected GitHub repository, and reads them back. */
function GithubSync(props: { loadRunId?: string; pipelineId?: string; format: DeployFormat }) {
  const reposFn = useServerFn(listGithubRepos);
  const repoId = useId();
  const pushFn = useServerFn(pushDeploymentToGithub);
  const pullFn = useServerFn(pullDeploymentFromGithub);
  const { data } = useQuery({ queryKey: ["github-repos"], queryFn: () => reposFn() });
  const [connectionId, setConnectionId] = useState("");
  const [busy, setBusy] = useState<"push" | "pull" | null>(null);
  const [pushed, setPushed] = useState<{ url: string; folder: string; files: string[] } | null>(null);
  const [pulled, setPulled] = useState<Array<{ path: string }> | null>(null);

  const repos = (data?.repos ?? []).filter((r) => r.hasToken);
  const target = repos.find((r) => r.id === connectionId) ?? repos[0];

  async function onPush() {
    if (!target) return;
    setBusy("push");
    setPulled(null);
    try {
      const res = await pushFn({
        data: {
          connectionId: target.id,
          format: props.format,
          ...(props.loadRunId ? { loadRunId: props.loadRunId } : {}),
          ...(props.pipelineId ? { pipelineId: props.pipelineId } : {}),
        },
      });
      setPushed({ url: res.url, folder: res.folder, files: res.pushed });
      if (res.ok) toast.success(`Saved ${res.pushed.length} files to ${res.repo}`);
      else toast.error(`Saved ${res.pushed.length} files; ${res.failed.length} could not be written`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save to GitHub");
    } finally {
      setBusy(null);
    }
  }

  async function onPull() {
    if (!target) return;
    setBusy("pull");
    setPushed(null);
    try {
      const res = await pullFn({ data: { connectionId: target.id } });
      setPulled(res.files.map((f: { path: string }) => ({ path: f.path })));
      toast.success(`Read ${res.files.length} files from ${res.repo}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not read from GitHub");
    } finally {
      setBusy(null);
    }
  }

  return (
    <div>
      <h3 className="text-sm font-semibold flex items-center gap-2">
        <Github className="size-4" /> GitHub
      </h3>
      {repos.length === 0 ? (
        <p className="text-xs text-muted-foreground mt-1">
          Connect a repository on the GitHub page to save these files into your own repository and pull team edits back.
        </p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground mt-1">
            Saves the {props.format === "terraform" ? "Terraform" : props.format === "yaml" ? "YAML" : "Terraform and YAML"}{" "}
            files into your repository, and reads the current files back out.
          </p>
          <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto] items-end mt-3">
            <div>
              <Label htmlFor={repoId} className="text-xs">Repository</Label>
              <Select value={target?.id ?? ""} onValueChange={setConnectionId}>
                <SelectTrigger id={repoId} className="h-9">
                  <SelectValue placeholder="Pick a repository" />
                </SelectTrigger>
                <SelectContent>
                  {repos.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {r.repo} · {r.scope === "workspace" ? "shared" : "personal"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button size="sm" onClick={onPush} disabled={busy !== null}>
              <CloudUpload className="size-3.5 mr-1" /> {busy === "push" ? "Saving…" : "Save to GitHub"}
            </Button>
            <Button size="sm" variant="outline" onClick={onPull} disabled={busy !== null}>
              <GitPullRequestArrow className="size-3.5 mr-1" /> {busy === "pull" ? "Reading…" : "Read files from GitHub"}
            </Button>
          </div>
          {pushed && (
            <div className="mt-3 rounded-md border border-border/60 p-3 text-xs">
              <a href={pushed.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                Open {pushed.folder} on GitHub
              </a>
              <ul className="mt-1.5 space-y-0.5 text-muted-foreground max-h-40 overflow-y-auto">
                {pushed.files.map((f) => (
                  <li key={f} className="font-mono">
                    {f}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {pulled && (
            <div className="mt-3 rounded-md border border-border/60 p-3 text-xs">
              <div className="font-medium">Files in the repository</div>
              <ul className="mt-1.5 space-y-0.5 text-muted-foreground max-h-40 overflow-y-auto">
                {pulled.map((f) => (
                  <li key={f.path} className="font-mono">
                    {f.path}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** Applies the generated infrastructure directly to the user's cloud account. */
function DirectDeploy(props: { loadRunId?: string; pipelineId?: string; provider: string | null }) {
  const accountId = useId();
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
          <CloudUpload className="size-4 text-primary" /> Deploy directly to your cloud <SectionHelp title="Deploy this pipeline" />
        </h3>
        <p className="text-xs text-muted-foreground">
          Delta applies this infrastructure to the account you pick, using the sign-in details you stored (AWS via a
          CloudFormation stack, Azure via an ARM deployment, Google Cloud via BigQuery and Cloud Storage).
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-56">
          <Label htmlFor={accountId} className="text-xs">Cloud account</Label>
          <Select value={connectionId} onValueChange={setConnectionId}>
            <SelectTrigger id={accountId}>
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
            {readableValue(status)}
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
        <ul className="space-y-2 text-sm max-h-56 overflow-y-auto">
          {events.map((e) => (
            <li key={e.id} className={e.level === "error" ? "text-destructive" : e.level === "warn" ? "text-amber-500" : "text-muted-foreground"}>
              <span className="font-medium" title={e.step}>{readableValue(e.step)}</span><div className="mt-0.5 break-words">{e.message}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
