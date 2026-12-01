import { Link, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { supabase } from "@/integrations/supabase/client";
import { amIAdmin } from "@/lib/admin.functions";
import { listThreads, createThread, deleteThread } from "@/lib/threads.functions";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Database,
  Plus,
  MessageSquare,
  Trash2,
  LayoutGrid,
  PlugZap,
  LogOut,
  Rocket,
  Workflow,
  ShieldCheck,
  SlidersHorizontal,
  FlaskConical,
  GitCompare,
  Users,
  Table2,
  Menu,
  MonitorPlay,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronDown,
  ChevronUp,
  Github,
  UserCircle,
} from "lucide-react";
import { WorkspaceSwitcher } from "@/components/WorkspaceSwitcher";
import deltaMark from "@/assets/delta-mark.png";
import deltaWordmark from "@/assets/delta-wordmark.png";
import { cn } from "@/lib/utils";
import { useScrollHint } from "@/hooks/use-scroll-hint";
import { toast } from "sonner";

const COLLAPSED_KEY = "delta_sidebar_collapsed";
const NAV_COLLAPSED_KEY = "delta_nav_collapsed";
const WIDTH_KEY = "delta_sidebar_width";
const MIN_WIDTH = 200;
const DEFAULT_WIDTH = 288;
/** Drag handle width (px) clamped to 50vw. */
function clampWidth(w: number) {
  const max = Math.floor(window.innerWidth * 0.5);
  return Math.min(Math.max(w, MIN_WIDTH), Math.max(max, MIN_WIDTH));
}

const NAV_ITEMS = [
  { to: "/connections", label: "Cloud connections", icon: PlugZap },
  { to: "/datasets", label: "Dataset explorer", icon: Table2 },

  { to: "/plans", label: "Plans", icon: LayoutGrid },
  { to: "/runs", label: "Load runs", icon: Rocket },
  { to: "/catalog", label: "Catalog & lineage", icon: Database },
  { to: "/pipelines", label: "Pipelines", icon: Workflow },
  { to: "/pipelines/new", label: "Build a pipeline", icon: Rocket },
  { to: "/console", label: "Provider console", icon: MonitorPlay },
  { to: "/azure-readiness", label: "Azure readiness", icon: ShieldCheck },
  { to: "/aws-readiness", label: "AWS readiness", icon: ShieldCheck },
  { to: "/governance", label: "Cost & governance", icon: ShieldCheck },
  { to: "/governance-rules", label: "Governance rules", icon: SlidersHorizontal },
  { to: "/stress", label: "Stress lab", icon: FlaskConical },
  { to: "/stress-datasets", label: "Fixture explorer", icon: Table2 },
  { to: "/stress-compare", label: "Compare runs", icon: GitCompare },
  { to: "/team", label: "Team & workspace", icon: Users },
  { to: "/github", label: "GitHub repositories", icon: Github },
  { to: "/profile", label: "Your profile", icon: UserCircle },
  { to: "/admin", label: "Admin", icon: ShieldCheck },
] as const;

/** A scroll box whose scrollbar stays hidden until the user scrolls. */
function AutoHideScroll({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  const ref = useScrollHint<HTMLDivElement>();
  return (
    <div ref={ref} className={cn("scroll-autohide", className)}>
      {children}
    </div>
  );
}

function SideLabel({
  collapsed,
  label,
  children,
  className,
}: {
  collapsed: boolean;
  label: string;
  children: ReactNode;
  className?: string;
}) {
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
  const adminFn = useServerFn(amIAdmin);
  const adminQ = useQuery({ queryKey: ["admin", "me"], queryFn: () => adminFn(), staleTime: 300_000 });
  const navItems = NAV_ITEMS.filter((i) => i.to !== "/admin" || adminQ.data?.admin === true);
  const [email, setEmail] = useState<string>("");
  const [collapsed, setCollapsed] = useState(false);
  const [navCollapsed, setNavCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_WIDTH);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? ""));
    try {
      setCollapsed(window.localStorage.getItem(COLLAPSED_KEY) === "1");
      setNavCollapsed(window.localStorage.getItem(NAV_COLLAPSED_KEY) === "1");
      const saved = Number(window.localStorage.getItem(WIDTH_KEY));
      if (Number.isFinite(saved) && saved > 0) setSidebarWidth(clampWidth(saved));
    } catch {
      // ignore storage errors
    }
  }, []);

  function startResize(e: ReactPointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    setDragging(true);
    setCollapsed(false);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, "0");
    } catch {
      // ignore storage errors
    }
    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(clampWidth(startWidth + (ev.clientX - startX)));
    };
    const onUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setDragging(false);
      try {
        window.localStorage.setItem(WIDTH_KEY, String(clampWidth(startWidth + (ev.clientX - startX))));
      } catch {
        // ignore storage errors
      }
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function toggleNavCollapsed() {
    setNavCollapsed((c) => {
      const next = !c;
      try {
        window.localStorage.setItem(NAV_COLLAPSED_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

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
      setMobileOpen(false);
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

  /** The menu body, shared by the desktop rail and the mobile full-width sheet. */
  function Menu_({ collapsed: isCollapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
    return (
      <>
        {!isCollapsed && (
          <div className="pt-3">
            <WorkspaceSwitcher />
          </div>
        )}
        <div className={cn("pb-3", isCollapsed ? "px-2 pt-3" : "px-3")}>
          <SideLabel collapsed={isCollapsed} label="New conversation">
            <Button
              size="sm"
              className={cn("w-full gap-2", isCollapsed ? "justify-center px-0" : "justify-start")}
              onClick={onNewThread}
            >
              <Plus className="size-4 shrink-0" /> {!isCollapsed && "New conversation"}
            </Button>
          </SideLabel>
        </div>
        <ScrollArea className="flex-1 px-2" type="scroll" scrollbarClassName="w-1.5 bg-transparent">
          {!isCollapsed && (
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground px-2 pt-2 pb-1">Threads</div>
          )}
          <div className="flex flex-col gap-0.5">
            {(threads ?? []).map((t) => (
              <div key={t.id} className="group flex items-center gap-1">
                <SideLabel collapsed={isCollapsed} label={t.title} className="flex-1 min-w-0">
                  <Link
                    to="/chat/$threadId"
                    params={{ threadId: t.id }}
                    onClick={onNavigate}
                    className={cn(
                      "flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent truncate",
                      isCollapsed && "justify-center px-0",
                      activeThreadId === t.id && "bg-accent text-accent-foreground",
                    )}
                  >
                    <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" />
                    {!isCollapsed && <span className="truncate">{t.title}</span>}
                  </Link>
                </SideLabel>
                {!isCollapsed && (
                  <button
                    onClick={() => onDelete(t.id)}
                    className="opacity-0 group-hover:opacity-100 focus:opacity-100 p-1 text-muted-foreground hover:text-destructive"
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
          {!isCollapsed && (
            <button
              onClick={toggleNavCollapsed}
              aria-label={navCollapsed ? "Expand menu" : "Collapse menu"}
              className="w-full flex items-center gap-2 px-2 py-1 text-[10px] uppercase tracking-widest text-muted-foreground hover:text-foreground"
            >
              <span className="flex-1 text-left">Menu</span>
              {navCollapsed ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
            </button>
          )}
          {isCollapsed && (
            <SideLabel collapsed label={navCollapsed ? "Show menu" : "Hide menu"}>
              <button
                onClick={toggleNavCollapsed}
                aria-label={navCollapsed ? "Expand menu" : "Collapse menu"}
                className="w-full flex items-center justify-center px-0 py-1.5 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground"
              >
                {navCollapsed ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
              </button>
            </SideLabel>
          )}
          {!navCollapsed && (
            <AutoHideScroll className="max-h-[45vh] overflow-y-auto space-y-0.5 pr-0.5">
              {navItems.map((item) => (
                <SideLabel key={item.to} collapsed={isCollapsed} label={item.label}>
                  <Link
                    to={item.to}
                    onClick={onNavigate}
                    className={cn(
                      "flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent",
                      isCollapsed && "justify-center px-0",
                    )}
                  >
                    <item.icon className="size-3.5 shrink-0" /> {!isCollapsed && item.label}
                  </Link>
                </SideLabel>
              ))}
            </AutoHideScroll>
          )}

          <SideLabel collapsed={isCollapsed} label="Sign out">
            <button
              onClick={onSignOut}
              className={cn(
                "w-full flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-accent text-left",
                isCollapsed && "justify-center px-0",
              )}
            >
              <LogOut className="size-3.5 shrink-0" /> {!isCollapsed && "Sign out"}
            </button>
          </SideLabel>
          {!isCollapsed && email && <div className="px-2 pt-1 text-[11px] text-muted-foreground truncate">{email}</div>}
        </div>
      </>
    );
  }

  return (
    <TooltipProvider delayDuration={200}>
      <div className="flex h-screen w-full overflow-hidden bg-background text-foreground">
        <aside
          className={cn(
            "relative hidden md:flex shrink-0 flex-col border-r border-border/60 bg-sidebar",
            dragging ? "" : "transition-[width] duration-200 motion-reduce:transition-none",
            collapsed ? "w-14" : "",
          )}
          style={collapsed ? undefined : { width: `${sidebarWidth}px` }}
        >
          <div className={cn(
            "shrink-0 border-b border-border/60",
            collapsed
              ? "flex flex-col items-center gap-2 px-1.5 py-2"
              : "grid h-16 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-3",
          )}>
            {collapsed ? (
              <img src={deltaMark} alt="Delta" className="size-9 shrink-0" />
            ) : (
              <img src={deltaWordmark} alt="Delta" className="h-7 w-auto min-w-0 max-w-full object-contain object-left" />
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={toggleCollapsed}
                  aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                  className="size-11 shrink-0 text-muted-foreground hover:text-foreground"
                >
                  {collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
                </Button>
              </TooltipTrigger>
              <TooltipContent side={collapsed ? "right" : "bottom"}>
                {collapsed ? "Expand sidebar" : "Collapse sidebar"}
              </TooltipContent>
            </Tooltip>
          </div>
          <Menu_ collapsed={collapsed} />
          {!collapsed && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              onPointerDown={startResize}
              className="absolute top-0 right-0 h-full w-1.5 cursor-ew-resize hover:bg-primary/30 active:bg-primary/50"
            />
          )}
        </aside>

        <main className="min-w-0 flex-1 flex flex-col overflow-hidden">
          {/* Mobile top bar with a full-width slide-over menu */}
          <div className="md:hidden grid h-16 shrink-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-3 border-b border-border/60 bg-sidebar">
            <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
              <SheetTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Open menu"
                  className="size-11 shrink-0 text-muted-foreground hover:text-foreground [&_svg]:size-5"
                >
                  <Menu className="size-5" />
                </Button>
              </SheetTrigger>
              <SheetContent side="left" className="w-full sm:max-w-none p-0 flex flex-col gap-0 bg-sidebar [&>button]:right-3 [&>button]:top-2.5 [&>button]:size-11 [&>button]:flex [&>button]:items-center [&>button]:justify-center [&>button]:rounded-md [&>button]:hover:bg-accent [&>button]:text-muted-foreground">
                <div className="grid h-16 shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 pl-3 pr-17 border-b border-border/60">
                  <img src={deltaWordmark} alt="Delta" className="h-7 w-auto min-w-0 max-w-full object-contain object-left" />
                  <SheetTitle className="sr-only">Delta</SheetTitle>
                </div>
                <Menu_ collapsed={false} onNavigate={() => setMobileOpen(false)} />
              </SheetContent>
            </Sheet>
            <img src={deltaWordmark} alt="Delta" className="h-7 w-auto min-w-0 max-w-full object-contain object-left" />
          </div>
          {children}
        </main>
      </div>
    </TooltipProvider>
  );
}
