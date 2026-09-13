import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { listThreads, createThread, deleteThread } from "@/lib/threads.functions";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Database, Plus, MessageSquare, Trash2, LayoutGrid, PlugZap, LogOut, Rocket, Workflow, ShieldCheck, FlaskConical, GitCompare, Users, Table2 } from "lucide-react";
import { WorkspaceSwitcher } from "@/components/WorkspaceSwitcher";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

export function AppShell({ children, activeThreadId }: { children: ReactNode; activeThreadId?: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const qc = useQueryClient();
  const listFn = useServerFn(listThreads);
  const createFn = useServerFn(createThread);
  const deleteFn = useServerFn(deleteThread);
  const [email, setEmail] = useState<string>("");

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? ""));
  }, []);

  const { data: threads } = useQuery({
    queryKey: ["threads"],
    queryFn: () => listFn(),
  });

  async function onNewThread() {
    try {
      const t = await createFn({ data: { title: "New conversation" } });
      // Refetch (not just invalidate) so the new thread is in the list before we navigate.
      await qc.refetchQueries({ queryKey: ["threads"] });
      await navigate({ to: "/chat/$threadId", params: { threadId: t.id } });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start a new conversation");
    }
  }

  async function onDelete(id: string) {
    await deleteFn({ data: { id } });
    await qc.invalidateQueries({ queryKey: ["threads"] });
    if (id === activeThreadId) navigate({ to: "/chat" });
  }

  async function onSignOut() {
    await supabase.auth.signOut();
    qc.clear();
    router.invalidate();
    navigate({ to: "/auth" });
    toast.success("Signed out");
  }

  return (
    <div className="flex h-screen w-full overflow-hidden bg-background text-foreground">
      <aside className="hidden md:flex w-72 flex-col border-r border-border/60 bg-sidebar">
        <div className="p-4 flex items-center gap-2 border-b border-border/60">
          <Database className="size-5 text-primary" />
          <span className="font-mono text-base tracking-tight">Delta</span>
        </div>
        <div className="pt-3">
          <WorkspaceSwitcher />
        </div>
        <div className="px-3 pb-3">
          <Button size="sm" className="w-full justify-start gap-2" onClick={onNewThread}>
            <Plus className="size-4" /> New conversation
          </Button>
        </div>
        <ScrollArea className="flex-1 px-2">
          <div className="text-[10px] uppercase tracking-widest text-muted-foreground px-2 pt-2 pb-1">Threads</div>
          <div className="flex flex-col gap-0.5">
            {(threads ?? []).map((t) => (
              <div key={t.id} className="group flex items-center gap-1">
                <Link
                  to="/chat/$threadId"
                  params={{ threadId: t.id }}
                  className={cn(
                    "flex-1 flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent truncate",
                    activeThreadId === t.id && "bg-accent text-accent-foreground",
                  )}
                >
                  <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{t.title}</span>
                </Link>
                <button
                  onClick={() => onDelete(t.id)}
                  className="opacity-0 group-hover:opacity-100 p-1 text-muted-foreground hover:text-destructive"
                  aria-label="Delete thread"
                >
                  <Trash2 className="size-3.5" />
                </button>
              </div>
            ))}
          </div>
        </ScrollArea>
        <div className="border-t border-border/60 p-2 space-y-0.5">
          <Link to="/datasets" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <Table2 className="size-3.5" /> Dataset explorer
          </Link>
          <Link to="/plans" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <LayoutGrid className="size-3.5" /> Plans
          </Link>
          <Link to="/runs" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <Rocket className="size-3.5" /> Load runs
          </Link>
          <Link to="/catalog" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <Database className="size-3.5" /> Catalog & lineage
          </Link>
          <Link to="/pipelines" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <Workflow className="size-3.5" /> Pipelines
          </Link>
          <Link to="/governance" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <ShieldCheck className="size-3.5" /> Cost & governance
          </Link>
          <Link to="/stress" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <FlaskConical className="size-3.5" /> Stress lab
          </Link>
          <Link to="/stress-compare" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <GitCompare className="size-3.5" /> Compare runs
          </Link>

          <Link to="/team" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <Users className="size-3.5" /> Team & workspace
          </Link>
          <Link to="/connections" className="flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent">
            <PlugZap className="size-3.5" /> Cloud connections
          </Link>
          <button
            onClick={onSignOut}
            className="w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent text-left"
          >
            <LogOut className="size-3.5" /> Sign out
          </button>
          {email && <div className="px-2 pt-1 text-[11px] text-muted-foreground truncate">{email}</div>}
        </div>
      </aside>
      <main className="flex-1 flex flex-col overflow-hidden">{children}</main>
    </div>
  );
}
