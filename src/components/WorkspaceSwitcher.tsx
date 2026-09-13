import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { createWorkspace, listWorkspaces } from "@/lib/workspaces.functions";
import { setActiveWorkspaceCookie } from "@/lib/workspace-cookie";
import { Building2, Plus } from "lucide-react";

export function WorkspaceSwitcher() {
  const qc = useQueryClient();
  const router = useRouter();
  const listFn = useServerFn(listWorkspaces);
  const createFn = useServerFn(createWorkspace);
  const [creating, setCreating] = useState(false);

  const { data } = useQuery({ queryKey: ["workspaces"], queryFn: () => listFn() });

  async function switchTo(id: string) {
    setActiveWorkspaceCookie(id);
    qc.clear();
    await router.invalidate();
    toast.success("Switched workspace");
  }

  async function onCreate() {
    const name = window.prompt("Name your new workspace");
    if (!name?.trim()) return;
    setCreating(true);
    try {
      const ws = await createFn({ data: { name: name.trim() } });
      setActiveWorkspaceCookie(ws.id);
      qc.clear();
      await router.invalidate();
      toast.success(`Created "${ws.name}"`);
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
          onClick={onCreate}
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
    </div>
  );
}
