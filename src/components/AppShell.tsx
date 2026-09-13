import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { listThreads, createThread, deleteThread } from "@/lib/threads.functions";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Database, Plus, MessageSquare, Trash2, LayoutGrid, PlugZap, LogOut, Rocket, Workflow, ShieldCheck, FlaskConical, GitCompare, Users, Table2, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import { WorkspaceSwitcher } from "@/components/WorkspaceSwitcher";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const COLLAPSED_KEY = "delta_sidebar_collapsed";

const NAV_ITEMS = [
  { to: "/datasets", label: "Dataset explorer", icon: Table2 },
  { to: "/plans", label: "Plans", icon: LayoutGrid },
  { to: "/runs", label: "Load runs", icon: Rocket },
  { to: "/catalog", label: "Catalog & lineage", icon: Database },
  { to: "/pipelines", label: "Pipelines", icon: Workflow },
  { to: "/governance", label: "Cost & governance", icon: ShieldCheck },
  { to: "/stress", label: "Stress lab", icon: FlaskConical },
  { to: "/stress-compare", label: "Compare runs", icon: GitCompare },
  { to: "/team", label: "Team & workspace", icon: Users },
  { to: "/connections", label: "Cloud connections", icon: PlugZap },
] as const;

function SideLabel({ collapsed, label, children, className }: { collapsed: boolean; label: string; children: ReactNode; className?: string }) {
  if (!collapsed) return <div className={className}>{children}</div>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <div className={className}>{children}</div>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

export function AppShell({ children, activeThreadId }: { children: ReactNode; activeThreadId?: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const qc = useQueryClient();
  const listFn = useServerFn(listThreads);
  const createFn = useServerFn(createThread);
  const deleteFn = useServerFn(deleteThread);
  const [email, setEmail] = useState<string>("");
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? ""));
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSED_KEY) === "1");
    } catch {
      // ignore storage errors
    }
  }, []);

  function toggleCollapsed() {
    setCollapsed((c) => {
      const next = !c;
      try {
        window.localStorage.setItem(COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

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
    <TooltipProvider delayDuration={200}>
    <div className="flex h-screen w-full overflow-hidden bg-background text-foreground">
      <aside
        className={cn(
          "hidden md:flex flex-col border-r border-border/60 bg-sidebar transition-[width] duration-200",
          collapsed ? "w-14" : "w-72",
        )}
      >
        <div className={cn("p-4 flex items-center gap-2 border-b border-border/60", collapsed && "justify-center px-2")}>
          <Database className="size-5 text-primary shrink-0" />
          {!collapsed && <span className="font-mono text-base tracking-tight">Delta</span>}
          <button
            onClick={toggleCollapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn(
              "p-1 rounded-md text-muted-foreground hover:text-foreground hover:bg-accent",
              !collapsed && "ml-auto",
            )}
          >
            {collapsed ? <PanelLeftOpen className="size-4" /> : <PanelLeftClose className="size-4" />}
          </button>
        </div>
        {!collapsed && (
          <div className="pt-3">
            <WorkspaceSwitcher />
          </div>
        )}
        <div className={cn("pb-3", collapsed ? "px-2 pt-3" : "px-3")}>
          <SideLabel collapsed={collapsed} label="New conversation">
            <Button
              size="sm"
              className={cn("w-full gap-2", collapsed ? "justify-center px-0" : "justify-start")}
              onClick={onNewThread}
            >
              <Plus className="size-4 shrink-0" /> {!collapsed && "New conversation"}
            </Button>
          </SideLabel>
        </div>
        <ScrollArea className="flex-1 px-2">
          {!collapsed && (
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground px-2 pt-2 pb-1">Threads</div>
          )}
          <div className="flex flex-col gap-0.5">
            {(threads ?? []).map((t) => (
              <div key={t.id} className="group flex items-center gap-1">
                <SideLabel collapsed={collapsed} label={t.title} className="flex-1 min-w-0">
                  <Link
                    to="/chat/$threadId"
                    params={{ threadId: t.id }}
                    className={cn(
                      "flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent truncate",
                      collapsed && "justify-center px-0",
                      activeThreadId === t.id && "bg-accent text-accent-foreground",
                    )}
                  >
                    <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                    {!collapsed && <span className="truncate">{t.title}</span>}
                  </Link>
                </SideLabel>
                {!collapsed && (
                  <button
                    onClick={() => onDelete(t.id)}
                    className="opacity-0 group-hover:opacity-100 p-1 text-muted-foreground hover:text-destructive"
                    aria-label="Delete thread"
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </ScrollArea>
        <div className="border-t border-border/60 p-2 space-y-0.5">
          {NAV_ITEMS.map((item) => (
            <SideLabel key={item.to} collapsed={collapsed} label={item.label}>
              <Link
                to={item.to}
                className={cn(
                  "flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent",
                  collapsed && "justify-center px-0",
                )}
              >
                <item.icon className="size-3.5 shrink-0" /> {!collapsed && item.label}
              </Link>
            </SideLabel>
          ))}
          <SideLabel collapsed={collapsed} label="Sign out">
            <button
              onClick={onSignOut}
              className={cn(
                "w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent text-left",
                collapsed && "justify-center px-0",
              )}
            >
              <LogOut className="size-3.5 shrink-0" /> {!collapsed && "Sign out"}
            </button>
          </SideLabel>
          {!collapsed && email && <div className="px-2 pt-1 text-[11px] text-muted-foreground truncate">{email}</div>}
        </div>
      </aside>
      <main className="flex-1 flex flex-col overflow-hidden">{children}</main>
    </div>
    </TooltipProvider>
  );
}
