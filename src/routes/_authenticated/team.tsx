import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { GithubRepoPanel } from "@/components/GithubRepoPanel";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  inviteMember,
  removeMember,
  renameWorkspace,
  revokeInvite,
  updateMemberRole,
  workspaceTeam,
} from "@/lib/workspaces.functions";
import { Users, Mail, Trash2, Copy } from "lucide-react";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/team")({
  head: () => ({
    meta: [
      { title: "Team & workspace · Delta" },
      {
        name: "description",
        content: "Manage your Delta workspace: invite data teammates, set roles, and share datasets and pipelines.",
      },
      { property: "og:title", content: "Team & workspace · Delta" },
      { property: "og:description", content: "Invite teammates and manage roles for your shared Delta workspace." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: TeamPage,
});

const ROLES = ["owner", "admin", "analyst", "viewer"] as const;
type Role = (typeof ROLES)[number];

const ROLE_HELP: Record<Role, string> = {
  owner: "Full control, including renaming the workspace and transferring ownership.",
  admin: "Everything analysts can do, plus managing members and cloud sign-in details.",
  analyst: "Create and run datasets, plans, loads and pipelines.",
  viewer: "Read-only access to everything in the workspace.",
};

function TeamPage() {
  const qc = useQueryClient();
  const teamFn = useServerFn(workspaceTeam);
  const inviteFn = useServerFn(inviteMember);
  const roleFn = useServerFn(updateMemberRole);
  const removeFn = useServerFn(removeMember);
  const revokeFn = useServerFn(revokeInvite);
  const renameFn = useServerFn(renameWorkspace);

  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("analyst");
  const [name, setName] = useState("");

  const { data } = useQuery({ queryKey: ["team"], queryFn: () => teamFn({}) });
  const canAdmin = data?.workspace.role === "owner" || data?.workspace.role === "admin";
  const isOwner = data?.workspace.role === "owner";

  const refresh = () => qc.invalidateQueries({ queryKey: ["team"] });

  const invite = useMutation({
    mutationFn: () => inviteFn({ data: { email, role } }),
    onSuccess: (res) => {
      setEmail("");
      toast.success(
        res.joinedImmediately
          ? `${res.email} was added to the workspace`
          : `Invite created for ${res.email} — share the invite link below`,
      );
      refresh();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const rename = useMutation({
    mutationFn: () => renameFn({ data: { workspaceId: data!.workspace.id, name } }),
    onSuccess: () => {
      toast.success("Workspace renamed");
      setName("");
      qc.invalidateQueries();
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-5">
          <div>
            <h1 className="text-2xl font-semibold flex items-center gap-2">
              <Users className="size-5 text-primary" /> Team & workspace <SectionHelp title="Team & workspace" />
            </h1>
            <p className="text-sm text-muted-foreground mt-1">
              Everyone in <span className="font-medium text-foreground">{data?.workspace.name ?? "this workspace"}</span>{" "}
              shares the same datasets, plans, loads, pipelines and governance history.
            </p>
          </div>

          {isOwner && (
            <Card className="p-4 space-y-2">
              <Label htmlFor="ws-name">Workspace name</Label>
              <div className="flex gap-2">
                <Input
                  id="ws-name"
                  placeholder={data?.workspace.name ?? "Workspace name"}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
                <Button onClick={() => rename.mutate()} disabled={!name.trim() || rename.isPending}>
                  Save workspace name
                </Button>
              </div>
            </Card>
          )}

          {canAdmin && (
            <Card className="p-4 space-y-3">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Invite a teammate</div>
              <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] items-end">
                <div className="min-w-0 space-y-1.5"><Label htmlFor="invite-email">Teammate’s email</Label>
                <Input
                  id="invite-email"
                  type="email"
                  placeholder="teammate@company.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                </div>
                <div className="space-y-1.5"><Label htmlFor="invite-role">Workspace role</Label>
                <select
                  id="invite-role"
                  className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                  value={role}
                  onChange={(e) => setRole(e.target.value as Role)}
                >
                  {ROLES.filter((r) => r !== "owner").map((r) => (
                    <option key={r} value={r}>
                      {readableValue(r)}
                    </option>
                  ))}
                </select>
                </div>
                <Button onClick={() => invite.mutate()} disabled={!email.includes("@") || invite.isPending}>
                  <Mail className="size-3.5 mr-1" /> Invite
                </Button>
              </div>
              <p className="text-xs text-muted-foreground">{ROLE_HELP[role]}</p>
              <p className="text-xs text-muted-foreground">Existing Delta users may be added immediately. Otherwise, copy and share the invite link below.</p>
            </Card>
          )}

          <Card className="p-4 space-y-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Members</div>
            <div className="divide-y divide-border/60">
              {(data?.members ?? []).map((m) => (
                <div key={m.id} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <div className="text-sm truncate">
                      {m.displayName ?? "Teammate"} {m.isMe && <span className="text-muted-foreground">(you)</span>}
                    </div>
                    <div className="text-xs text-muted-foreground">
                      joined {new Date(m.joinedAt).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {canAdmin ? (
                      <select
                        aria-label={`Workspace role for ${m.displayName ?? "teammate"}`}
                        title={`${ROLE_HELP[m.role as Role]} Changes take effect immediately.`}
                        className="h-8 rounded-md border border-input bg-background px-2 text-xs"
                        value={m.role}
                        onChange={async (e) => {
                          try {
                            await roleFn({ data: { memberId: m.id, role: e.target.value as Role } });
                            toast.success("Role updated");
                            refresh();
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : "Could not update role");
                          }
                        }}
                      >
                        {ROLES.filter((r) => r !== "owner" || isOwner).map((r) => (
                          <option key={r} value={r}>
                            {readableValue(r)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <span className="text-xs font-mono text-muted-foreground">{m.role}</span>
                    )}
                    {canAdmin && !m.isMe && (
                      <button
                        className="p-1 text-muted-foreground hover:text-destructive"
                        aria-label="Remove member"
                        onClick={async () => {
                          try {
                            await removeFn({ data: { memberId: m.id } });
                            toast.success("Member removed");
                            refresh();
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : "Could not remove member");
                          }
                        }}
                      >
                        <Trash2 className="size-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </Card>

          {canAdmin && (data?.invites ?? []).some((i) => !i.accepted_at) && (
            <Card className="p-4 space-y-3">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Pending invites</div>
              <div className="divide-y divide-border/60">
                {(data?.invites ?? [])
                  .filter((i) => !i.accepted_at)
                  .map((i) => (
                    <div key={i.id} className="flex items-center justify-between gap-3 py-2">
                      <div className="min-w-0">
                        <div className="text-sm truncate">{i.email}</div>
                        <div className="text-xs text-muted-foreground font-mono">
                          {i.role} · expires {new Date(i.expires_at).toLocaleDateString()}
                        </div>
                      </div>
                      <div className="flex items-center gap-1">
                        <button
                          className="p-1 text-muted-foreground hover:text-foreground"
                          aria-label="Copy invite link"
                          onClick={() => {
                            navigator.clipboard.writeText(`${window.location.origin}/join?token=${i.token}`);
                            toast.success("Invite link copied");
                          }}
                        >
                          <Copy className="size-3.5" />
                        </button>
                        <button
                          className="p-1 text-muted-foreground hover:text-destructive"
                          aria-label="Revoke invite"
                          onClick={async () => {
                            try {
                              await revokeFn({ data: { inviteId: i.id } });
                              toast.success("Invite revoked");
                              refresh();
                            } catch (err) {
                              toast.error(err instanceof Error ? err.message : "Could not revoke invite");
                            }
                          }}
                        >
                          <Trash2 className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
              </div>
            </Card>
          )}

          <GithubRepoPanel fixedScope="workspace" title="Shared GitHub repositories" />

          <Card className="p-4 text-xs text-muted-foreground space-y-1">
            {ROLES.map((r) => (
              <div key={r}>
                <span className="font-mono text-foreground">{r}</span> — {ROLE_HELP[r]}
              </div>
            ))}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
