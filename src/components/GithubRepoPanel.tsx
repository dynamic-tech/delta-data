import { useEffect, useId, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import {
  listGithubRepos,
  connectGithubRepo,
  deleteGithubRepo,
  verifyGithubRepo,
  startGithubOAuth,
  listMyGithubAccounts,
  listAccountRepos,
  connectRepoFromAccount,
  disconnectGithubAccount,
} from "@/lib/github.functions";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "sonner";
import { Github, Trash2, RefreshCw, LogOut } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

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
  const formId = useId();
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
    // Open the window during the click so pop-up blockers allow it; GitHub
    // can't be shown inside the preview frame.
    const popup = window.open("about:blank", "delta-github", "width=620,height=760");
    setBusy(true);
    try {
      const res = await oauthFn({ data: { origin: window.location.origin } });
      if (popup) popup.location.href = res.url;
      else window.location.href = res.url;
    } catch (err) {
      popup?.close();
      toast.error(err instanceof Error ? err.message : "GitHub sign-in is unavailable");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    function onMessage(e: MessageEvent) {
      if (e.origin !== window.location.origin) return;
      const d = e.data as { type?: string; ok?: boolean; message?: string; accountId?: string | null };
      if (d?.type !== "delta-github-oauth") return;
      if (d.ok) {
        toast.success(d.message ?? "Signed in to GitHub");
        void qc.invalidateQueries({ queryKey: ["github-accounts"] });
        if (d.accountId) setPickAccount(d.accountId);
      } else toast.error(d.message ?? "GitHub sign-in failed");
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [qc]);

  const [pickAccount, setPickAccount] = useState<string | null>(null);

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
            <Github className="size-4" /> {title ?? "GitHub repositories"} <SectionHelp title="GitHub" />
          </h2>
          <p className="text-xs text-muted-foreground mt-1">
            Delta saves the generated Terraform or YAML into the repository and reads files back out of it, so your
            deployment code lives with the rest of your team's work.
            {counts && !fixedScope
              ? ` Shared: ${counts.workspace} of ${data?.limit ?? 10} · Personal: ${counts.user} of ${data?.limit ?? 10}.`
              : ""}
          </p>
        </div>
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
          <Github className="size-3.5 mr-1.5" /> {open ? "Cancel" : "Use a token instead"}
        </Button>
      </div>

      <GithubAccountsSection
        fixedScope={fixedScope}
        busy={busy}
        onSignIn={onOauth}
        pickAccount={pickAccount}
        setPickAccount={setPickAccount}
        canShare={data?.role === "owner" || data?.role === "admin"}
      />

      {open && (
        <form onSubmit={onConnect} className="grid gap-3 rounded-md border border-border/60 p-3">
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <Label htmlFor={`${formId}-repo`}>Repository *</Label>
              <Input id={`${formId}-repo`} value={repo} onChange={(e) => setRepo(e.target.value)} required placeholder="your-team/data-pipelines" />
              <p className="text-[11px] text-muted-foreground mt-1">Owner and name, or paste the GitHub URL.</p>
            </div>
            <div>
              <Label htmlFor={`${formId}-token`}>Access token *</Label>
              <Input
                id={`${formId}-token`}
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
              <Label htmlFor={`${formId}-name`}>Name (optional)</Label>
              <Input id={`${formId}-name`} value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Team data pipelines" />
            </div>
            <div>
              <Label htmlFor={`${formId}-branch`} help="Enter the exact GitHub branch name, such as main. Leave blank to use the repository's default branch.">Branch (optional)</Label>
              <Input id={`${formId}-branch`} value={branch} onChange={(e) => setBranch(e.target.value)} placeholder="Default branch" />
            </div>
            <div>
              <Label htmlFor={`${formId}-folder`}>Folder for deployment files</Label>
              <Input id={`${formId}-folder`} value={basePath} onChange={(e) => setBasePath(e.target.value)} placeholder="delta" />
            </div>
          </div>
          {!fixedScope && (
            <div className="md:w-1/2">
              <Label htmlFor={`${formId}-scope`} help="Choose whether only you or members of this workspace can use this repository connection.">Who can use it</Label>
              <Select value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
                <SelectTrigger id={`${formId}-scope`}>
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
                  {r.repo} · Branch: {r.branch} · Folder: {r.basePath || "root"} · Access: {r.scope === "user" ? "personal" : "workspace"} ·{" "}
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
        <ul className="mt-2 space-y-2 text-left text-sm">
          {steps.map((s, i) => (
            <li key={i} className={s.ok ? "text-muted-foreground" : "text-destructive"}>
              <span className="font-medium">{s.ok ? "Passed" : "Needs attention"} · {readableValue(s.step)}</span><div className="mt-0.5 break-words">{s.message}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Signed-in GitHub accounts (reusable across workspaces) and the repo picker. */
function GithubAccountsSection({
  fixedScope,
  busy,
  onSignIn,
  pickAccount,
  setPickAccount,
  canShare,
}: {
  fixedScope?: "workspace" | "user";
  busy: boolean;
  onSignIn: () => void;
  pickAccount: string | null;
  setPickAccount: (id: string | null) => void;
  canShare: boolean;
}) {
  const qc = useQueryClient();
  const accountsFn = useServerFn(listMyGithubAccounts);
  const pickerId = useId();
  const reposFn = useServerFn(listAccountRepos);
  const linkFn = useServerFn(connectRepoFromAccount);
  const forgetFn = useServerFn(disconnectGithubAccount);
  const { data } = useQuery({ queryKey: ["github-accounts"], queryFn: () => accountsFn() });
  const accounts = data?.accounts ?? [];

  const [filter, setFilter] = useState("");
  const [repo, setRepo] = useState("");
  const [scope, setScope] = useState<"workspace" | "user">(fixedScope ?? (canShare ? "workspace" : "user"));
  const [basePath, setBasePath] = useState("delta");
  const [linking, setLinking] = useState(false);

  const repoQuery = useQuery({
    queryKey: ["github-account-repos", pickAccount],
    queryFn: () => reposFn({ data: { accountId: pickAccount! } }),
    enabled: Boolean(pickAccount),
  });
  const repos = useMemo(
    () =>
      (repoQuery.data?.repos ?? []).filter((r) => r.fullName.toLowerCase().includes(filter.trim().toLowerCase())),
    [repoQuery.data, filter],
  );

  async function link() {
    if (!pickAccount || !repo) return;
    setLinking(true);
    try {
      const res = await linkFn({ data: { accountId: pickAccount, repo, scope, basePath } });
      await qc.invalidateQueries({ queryKey: ["github-repos"] });
      toast.success(`Connected ${res.repo}`);
      setRepo("");
      setPickAccount(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not connect that repository");
    } finally {
      setLinking(false);
    }
  }

  async function forget(id: string, login: string) {
    if (!confirm(`Forget the GitHub account ${login}? Repositories connected through it will stop syncing.`)) return;
    try {
      await forgetFn({ data: { accountId: id } });
      await qc.invalidateQueries({ queryKey: ["github-accounts"] });
      await qc.invalidateQueries({ queryKey: ["github-repos"] });
      if (pickAccount === id) setPickAccount(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove the account");
    }
  }

  return (
    <div className="rounded-md border border-border/60 p-3 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium">Your GitHub accounts</div>
          <p className="text-xs text-muted-foreground">
            Sign in once and reuse the account in any of your workspaces. Delta asks GitHub for access to repository
            contents and workflow files, and keeps the access key encrypted for you only.
          </p>
        </div>
        <Button size="sm" onClick={onSignIn} disabled={busy || data?.oauthAvailable === false}>
          <Github className="size-3.5 mr-1.5" /> {accounts.length ? "Add another account" : "Sign in with GitHub"}
        </Button>
      </div>
      {data?.oauthAvailable === false && (
        <p className="text-xs text-amber-500">
          GitHub sign-in hasn't been switched on for this app yet. You can still connect with a token below.
        </p>
      )}

      {accounts.map((a) => (
        <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/40 px-3 py-2">
          <div className="flex items-center gap-2 text-sm">
            {a.avatarUrl ? <img src={a.avatarUrl} alt="" className="size-6 rounded-full" /> : <Github className="size-4" />}
            <span className="font-medium">{a.login}</span>
          </div>
          <div className="flex items-center gap-1">
            <Button size="sm" variant={pickAccount === a.id ? "secondary" : "outline"} onClick={() => setPickAccount(pickAccount === a.id ? null : a.id)}>
              {pickAccount === a.id ? "Close" : "Choose a repository"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => forget(a.id, a.login)} aria-label={`Forget ${a.login}`}>
              <LogOut className="size-4" />
            </Button>
          </div>
        </div>
      ))}

      {pickAccount && (
        <div className="grid gap-3 rounded border border-border/40 p-3">
          <div className="space-y-1.5"><Label htmlFor={`${pickerId}-search`} help="Filter the repositories available through this GitHub account. Repositories marked read-only cannot receive deployment files.">Search your repositories</Label><Input id={`${pickerId}-search`} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Repository owner or name" /></div>
          <div className="max-h-64 overflow-y-auto rounded border border-border/40">
            {repoQuery.isLoading && <p className="p-3 text-xs text-muted-foreground">Loading repositories…</p>}
            {repoQuery.error && <p className="p-3 text-xs text-destructive">{(repoQuery.error as Error).message}</p>}
            {repos.map((r) => (
              <button
                key={r.fullName}
                type="button"
                disabled={!r.canPush}
                onClick={() => setRepo(r.fullName)}
                className={`flex w-full items-center justify-between px-3 py-2 text-left text-sm hover:bg-muted/50 disabled:opacity-50 ${repo === r.fullName ? "bg-muted" : ""}`}
              >
                <span className="font-mono text-xs">{r.fullName}</span>
                <span className="text-[11px] text-muted-foreground">
                  {r.private ? "private" : "public"}
                  {r.canPush ? "" : " · read-only"}
                </span>
              </button>
            ))}
            {!repoQuery.isLoading && repos.length === 0 && !repoQuery.error && (
              <p className="p-3 text-xs text-muted-foreground">No repositories match.</p>
            )}
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <Label htmlFor={`${pickerId}-folder`}>Folder for deployment files</Label>
              <Input id={`${pickerId}-folder`} value={basePath} onChange={(e) => setBasePath(e.target.value)} placeholder="delta" />
            </div>
            {!fixedScope && (
              <div>
                <Label htmlFor={`${pickerId}-scope`} help="Choose whether only you or this workspace can use the repository connection. Sharing requires workspace permission.">Who can use it</Label>
                <Select value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
                  <SelectTrigger id={`${pickerId}-scope`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="workspace" disabled={!canShare}>Shared with the workspace</SelectItem>
                    <SelectItem value="user">Only me (personal)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>
          <div>
            <Button size="sm" onClick={link} disabled={!repo || linking}>
              {linking ? "Connecting…" : repo ? `Connect ${repo}` : "Pick a repository"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
