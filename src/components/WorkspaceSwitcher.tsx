import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { createWorkspace, listWorkspaces } from "@/lib/workspaces.functions";
import { setActiveWorkspaceCookie } from "@/lib/workspace-cookie";
import { Building2, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export function WorkspaceSwitcher() {
  const qc = useQueryClient();
  const router = useRouter();
  const listFn = useServerFn(listWorkspaces);
  const createFn = useServerFn(createWorkspace);
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");

  const { data } = useQuery({ queryKey: ["workspaces"], queryFn: () => listFn() });

  // Conversations are saved on the server as each message is sent, so switching
  // only has to drop the old workspace's cached data and open the new one's.
  async function switchTo(id: string) {
    setActiveWorkspaceCookie(id);
    await qc.cancelQueries();
    // Reset (not just clear) so mounted lists like the conversation sidebar refetch.
    await qc.resetQueries();
    // Leave the old workspace's conversation and open the newest one in the new workspace.
    await router.invalidate();
    await router.navigate({ to: "/chat" });
    const name = workspaces.find((w) => w.id === id)?.name ?? "workspace";
    toast.success(`Switched to "${name}"`);
  }

  async function onCreate() {
    if (!name.trim()) return;
    setCreating(true);
    try {
      const ws = await createFn({ data: { name: name.trim() } });
      setActiveWorkspaceCookie(ws.id);
      await qc.cancelQueries();
      await qc.resetQueries();
      await router.navigate({ to: "/chat" });
      toast.success(`Created "${ws.name}"`);
      setOpen(false);
      setName("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the workspace");
    } finally {
      setCreating(false);
    }
  }

  const workspaces = data?.workspaces ?? [];

  return (
    <div className="px-3 pb-2 space-y-1">
      <label htmlFor="ws-switch" className="text-[10px] uppercase tracking-widest text-muted-foreground px-1">
        Workspace
      </label>
      <div className="flex items-center gap-1">
        <Building2 className="size-3.5 text-muted-foreground shrink-0" />
        <select
          id="ws-switch"
          className="flex-1 h-8 rounded-md border border-input bg-background px-2 text-xs truncate"
          value={data?.activeId ?? ""}
          onChange={(e) => switchTo(e.target.value)}
        >
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <button
          onClick={() => setOpen(true)}
          disabled={creating}
          aria-label="Create workspace"
          className="p-1 text-muted-foreground hover:text-foreground"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
      {data?.activeRole && (
        <div className="px-1 text-[10px] text-muted-foreground font-mono">your role: {data.activeRole}</div>
      )}
      <Dialog open={open} onOpenChange={(o) => !creating && setOpen(o)}>
        <DialogContent className="sm:max-w-md">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onCreate();
            }}
            className="space-y-4"
          >
            <DialogHeader>
              <DialogTitle>Create a workspace</DialogTitle>
              <DialogDescription>
                A workspace keeps its own conversations, datasets, pipelines and cloud accounts. You'll be its owner.
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="ws-name">Workspace name</Label>
              <Input
                id="ws-name"
                autoFocus
                maxLength={80}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g. Analytics team"
              />
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => setOpen(false)} disabled={creating}>
                Cancel
              </Button>
              <Button type="submit" disabled={creating || !name.trim()}>
                {creating ? "Creating…" : "Create workspace"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
