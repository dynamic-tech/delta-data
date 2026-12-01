import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { adminGithubCommits, adminGithubIssues, amIAdmin, listAgentErrors, listAllUsers } from "@/lib/admin.functions";
import { ColumnHeading, SectionHelp } from "@/components/HelpText";
import { Label } from "@/components/ui/label";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/admin")({
  head: () => ({
    meta: [
      { title: "Admin dashboard — Delta" },
      { name: "description", content: "Agent errors, users, GitHub issues and commit history for Delta admins." },
      { property: "og:title", content: "Admin dashboard — Delta" },
      { property: "og:description", content: "Agent errors, users, GitHub issues and commit history." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AdminPage,
});

const fmt = (d: string | null) => (d ? new Date(d).toLocaleString() : "Never");

function AdminPage() {
  const check = useServerFn(amIAdmin);
  const me = useQuery({ queryKey: ["admin", "me"], queryFn: () => check() });
  return (
    <AppShell>
      <div className="w-full min-w-0 flex-1 overflow-y-auto space-y-4 p-4 sm:p-6">
        <h1 className="text-2xl font-semibold">Admin dashboard <SectionHelp title="Admin dashboard" /></h1>
        {me.isLoading ? (
          <p className="text-muted-foreground">Checking access…</p>
        ) : !me.data?.admin ? (
          <Card className="p-6">This page is only available to admins.</Card>
        ) : (
          <Tabs defaultValue="errors">
            <TabsList>
              <TabsTrigger value="errors">Agent errors</TabsTrigger>
              <TabsTrigger value="users">Users</TabsTrigger>
              <TabsTrigger value="github">GitHub</TabsTrigger>
            </TabsList>
            <TabsContent value="errors"><ErrorsTab /></TabsContent>
            <TabsContent value="users"><UsersTab /></TabsContent>
            <TabsContent value="github"><GithubTab /></TabsContent>
          </Tabs>
        )}
      </div>
    </AppShell>
  );
}

function useUsers() {
  const fn = useServerFn(listAllUsers);
  return useQuery({ queryKey: ["admin", "users"], queryFn: () => fn() });
}

function ErrorsTab() {
  const fn = useServerFn(listAgentErrors);
  const users = useUsers();
  const [userId, setUserId] = useState("");
  const q = useQuery({
    queryKey: ["admin", "errors", userId],
    queryFn: () => fn({ data: userId ? { userId, limit: 500 } : { limit: 500 } }),
  });
  const emails = useMemo(() => new Map((users.data ?? []).map((u) => [u.id, u.email])), [users.data]);
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="err-user">User</Label>
        <select id="err-user" value={userId} onChange={(e) => setUserId(e.target.value)} className="rounded-md border bg-background px-2 py-1 text-sm">
          <option value="">All users</option>
          {(users.data ?? []).map((u) => <option key={u.id} value={u.id}>{u.email}</option>)}
        </select>
        <span className="text-sm text-muted-foreground">Showing {q.data?.length ?? 0} errors · up to 500</span>
      </div>
      {q.error && <p className="text-destructive">{(q.error as Error).message}</p>}
      {q.data?.length === 0 && <p className="text-muted-foreground">No agent errors logged.</p>}
      <div className="space-y-2">
        {(q.data ?? []).map((e) => (
          <details key={e.id} className="rounded-md border p-3">
            <summary className="cursor-pointer text-sm">
              <span className="text-muted-foreground">{fmt(e.created_at)}</span> · <Badge variant="outline">{readableValue(e.source)}</Badge>{" "}
              {e.user_id ? emails.get(e.user_id) ?? e.user_id : "unknown user"} — <span className="break-words">{e.message}</span>
            </summary>
            <pre className="mt-2 overflow-x-auto whitespace-pre-wrap text-xs text-muted-foreground">
              {`Source: ${e.source}\nConversation ID: ${e.thread_id ?? "Not recorded"}\nWorkspace ID: ${e.workspace_id ?? "Not recorded"}\nTechnical details: ${e.detail}`}
            </pre>
          </details>
        ))}
      </div>
    </Card>
  );
}

function UsersTab() {
  const q = useUsers();
  return (
    <Card className="overflow-x-auto p-4">
      {q.error && <p className="text-destructive">{(q.error as Error).message}</p>}
      <table className="w-full text-sm">
        <thead className="text-left text-muted-foreground">
          <tr>{["User", "Login method", "Status", "Last login", "Joined"].map(text => <th key={text} className="p-2"><ColumnHeading text={text} /></th>)}</tr>
        </thead>
        <tbody>
          {(q.data ?? []).map((u) => (
            <tr key={u.id} className="border-t">
              <td className="p-2">{u.email}{u.roles.length > 0 && <Badge className="ml-2" variant="secondary">{u.roles.map(readableValue).join(", ")}</Badge>}</td>
              <td className="p-2">{u.methods.map(readableValue).join(", ") || "Not recorded"}</td>
              <td className="p-2"><Badge variant={u.status === "Active" ? "default" : "outline"}>{u.status}</Badge></td>
              <td className="p-2">{fmt(u.lastSignIn)}</td>
              <td className="p-2">{fmt(u.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted-foreground">{q.data?.length ?? 0} users</p>
    </Card>
  );
}

function GithubTab() {
  const issuesFn = useServerFn(adminGithubIssues);
  const commitsFn = useServerFn(adminGithubCommits);
  const issues = useQuery({ queryKey: ["admin", "issues"], queryFn: () => issuesFn({ data: {} }) });
  const commits = useQuery({ queryKey: ["admin", "commits"], queryFn: () => commitsFn({ data: {} }) });
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Repository: <span className="font-medium text-foreground">{issues.data?.repo ?? "dynamic-tech/delta-data"}</span></p>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="min-w-0 space-y-2 p-4">
          <h2 className="font-semibold">Issues <SectionHelp title="Issues" /></h2>
          {issues.data?.error && <p className="text-destructive text-sm">{issues.data.error}</p>}
          {(issues.data?.items ?? []).map((i) => (
            <a key={i.number} href={i.url} target="_blank" rel="noreferrer" className="block rounded-md border p-2 text-sm hover:bg-muted">
              <div className="flex items-center gap-2"><Badge variant={i.state === "open" ? "default" : "secondary"}>{i.state}</Badge><span className="min-w-0 truncate">#{i.number} {i.title}</span></div>
              <div className="mt-1 text-xs text-muted-foreground">{i.author} · {i.comments} comments · {fmt(i.updatedAt)}{i.labels.length ? ` · ${i.labels.join(", ")}` : ""}</div>
            </a>
          ))}
        </Card>
        <Card className="min-w-0 space-y-2 p-4">
          <h2 className="font-semibold">Commit history <SectionHelp title="Commit history" /></h2>
          {commits.data?.error && <p className="text-destructive text-sm">{commits.data.error}</p>}
          {(commits.data?.items ?? []).map((c) => (
            <a key={c.sha} href={c.url} target="_blank" rel="noreferrer" className="block rounded-md border p-2 text-sm hover:bg-muted">
              <div className="truncate"><code className="text-xs">{c.sha.slice(0, 7)}</code> {c.message.split("\n")[0]}</div>
              <div className="mt-1 text-xs text-muted-foreground">{c.author} · {fmt(c.date)}</div>
            </a>
          ))}
        </Card>
      </div>
    </div>
  );
}
