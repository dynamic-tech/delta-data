import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  listGithubRepos,
  connectGithubRepo,
  deleteGithubRepo,
  verifyGithubRepo,
  startGithubOAuth,
} from "@/lib/github.functions";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Github, Trash2, RefreshCw } from "lucide-react";
import { Link } from "@tanstack/react-router";

/**
 * Connect and manage GitHub repositories. Rendered on the GitHub page, the
 * team page (shared repositories) and the profile page (personal ones).
 */
export function GithubRepoPanel({
  fixedScope,
  title,
  compact,
}: {
  fixedScope?: "workspace" | "user";
  title?: string;
  compact?: boolean;
}) {
  const listFn = useServerFn(listGithubRepos);
  const connectFn = useServerFn(connectGithubRepo);
  const deleteFn = useServerFn(deleteGithubRepo);
  const oauthFn = useServerFn(startGithubOAuth);
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ["github-repos"], queryFn: () => listFn() });

  const [open, setOpen] = useState(false);
  const [repo, setRepo] = useState("");
  const [token, setToken] = useState("");
  const [label, setLabel] = useState("");
  const [branch, setBranch] = useState("");
  const [basePath, setBasePath] = useState("delta");
  const [scope, setScope] = useState<"workspace" | "user">(fixedScope ?? "workspace");
  const [busy, setBusy] = useState(false);

  const repos = (data?.repos ?? []).filter((r) => (fixedScope ? r.scope === fixedScope : true));
  const counts = data?.counts;

  async function onConnect(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await connectFn({
        data: {
          repo,
          token,
          scope,
          ...(label ? { label } : {}),
          ...(branch ? { branch } : {}),
          ...(basePath ? { basePath } : {}),
        },
      });
      await qc.invalidateQueries({ queryKey: ["github-repos"] });
      setRepo("");
      setToken("");
      setLabel("");
      setBranch("");
      setOpen(false);
      toast.success(`Connected ${res.repo}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not connect that repository");
    } finally {
      setBusy(false);
    }
  }

  async function onOauth() {
    if (!repo.trim()) {
      toast.error("Enter the repository first, e.g. acme-data/warehouse");
      return;
    }
    setBusy(true);
    try {
      const res = await oauthFn({
        data: {
          repo,
          scope,
          origin: window.location.origin,
          ...(label ? { label } : {}),
          ...(branch ? { branch } : {}),
          ...(basePath ? { basePath } : {}),
        },
      });
      window.location.href = res.url;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "GitHub sign-in is unavailable");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    try {
      await deleteFn({ data: { id } });
      await qc.invalidateQueries({ queryKey: ["github-repos"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove it");
    }
  }

  return (
    <Card className="p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold flex items-center gap-2">
            <Github className="size-4" /> {title ?? "GitHub repositories"}
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            Delta saves the generated Terraform or YAML into the repository and reads files back out of it, so your
            deployment code lives with the rest of your team's work.
            {counts && !fixedScope
              ? ` Shared: ${counts.workspace} of ${data?.limit ?? 10} · Personal: ${counts.user} of ${data?.limit ?? 10}.`
              : ""}
          </p>
        </div>
        <Button size="sm" variant={open ? "ghost" : "default"} onClick={() => setOpen(!open)}>
          <Github className="size-3.5 mr-1.5" /> {open ? "Cancel" : "Connect a repository"}
        </Button>
      </div>

      {open && (
        <form onSubmit={onConnect} className="grid gap-3 rounded-md border border-border/60 p-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <Label>Repository *</Label>
              <Input value={repo} onChange={(e) => setRepo(e.target.value)} required placeholder="acme-data/warehouse" />
              <p className="text-[11px] text-muted-foreground mt-1">Owner and name, or paste the GitHub URL.</p>
            </div>
            <div>
              <Label>Access token *</Label>
              <Input
                type="password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="github_pat_… or ghp_…"
              />
              <p className="text-[11px] text-muted-foreground mt-1">
                Needs <span className="font-mono">Contents: Read and write</span>. Stored encrypted, never shown again.{" "}
                <Link to="/github" className="text-primary hover:underline">
                  Setup steps
                </Link>
              </p>
            </div>
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <div>
              <Label>Name (optional)</Label>
              <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Warehouse repo" />
            </div>
            <div>
              <Label>Branch (optional)</Label>
              <Input value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="main" />
            </div>
            <div>
              <Label>Folder for deployment files</Label>
              <Input value={basePath} onChange={(e) => setBasePath(e.target.value)} placeholder="delta" />
            </div>
          </div>
          {!fixedScope && (
            <div className="md:w-1/2">
              <Label>Who can use it</Label>
              <Select value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="workspace">Shared with the workspace</SelectItem>
                  <SelectItem value="user">Only me (personal)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" size="sm" disabled={busy || !repo || token.length < 20}>
              {busy ? "Connecting…" : "Connect with a token"}
            </Button>
            {data?.oauthAvailable && (
              <Button type="button" size="sm" variant="outline" onClick={onOauth} disabled={busy}>
                <Github className="size-3.5 mr-1.5" /> Sign in with GitHub instead
              </Button>
            )}
          </div>
        </form>
      )}

      <div className="space-y-2">
        {repos.map((r) => (
          <div key={r.id} className="rounded-md border border-border/60 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-sm font-medium">{r.label}</div>
                <div className="text-xs text-muted-foreground font-mono">
                  {r.repo} · {r.branch} · {r.basePath || "root"} · {r.scope === "user" ? "personal" : "shared"} ·{" "}
                  {r.authType === "oauth" ? "GitHub sign-in" : "token"}
                  {r.hasToken ? "" : " · no token stored"}
                </div>
              </div>
              <div className="flex items-center gap-1">
                <VerifyRepoButton id={r.id} />
                <Button size="sm" variant="ghost" onClick={() => onDelete(r.id)} aria-label={`Remove ${r.label}`}>
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </div>
          </div>
        ))}
        {repos.length === 0 && (
          <p className="text-sm text-muted-foreground">
            {compact ? "No repositories connected yet." : "No repositories connected yet — connect one to keep your deployment files in Git."}
          </p>
        )}
      </div>
    </Card>
  );
}

function VerifyRepoButton({ id }: { id: string }) {
  const verifyFn = useServerFn(verifyGithubRepo);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<Array<{ step: string; ok: boolean; message: string }> | null>(null);

  return (
    <div className="text-right">
      <Button
        size="sm"
        variant="secondary"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setSteps(null);
          try {
            const res = await verifyFn({ data: { id } });
            setSteps(res.steps);
            if (res.ok) toast.success("Repository access confirmed");
            else toast.error("Check the details below");
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Check failed");
          } finally {
            setBusy(false);
          }
        }}
      >
        <RefreshCw className={`size-3.5 mr-1.5 ${busy ? "animate-spin" : ""}`} /> Check access
      </Button>
      {steps && (
        <ul className="mt-2 space-y-0.5 text-left text-xs font-mono">
          {steps.map((s, i) => (
            <li key={i} className={s.ok ? "text-muted-foreground" : "text-destructive"}>
              {s.ok ? "PASS" : "FAIL"} · {s.step} · {s.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
