import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { claimAdminRole, governanceOverview } from "@/lib/platform.functions";
import { formatUsd } from "@/lib/governance";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { SectionHelp, Explained } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/governance")({
  head: () => ({
    meta: [
      { title: "Cost & governance · Delta" },
      {
        name: "description",
        content: "Cross-cloud cost tracking, storage optimization recommendations, roles and an audit trail of every action.",
      },
      { property: "og:title", content: "Cost & governance · Delta" },
      { property: "og:description", content: "Cross-cloud cost tracking, optimization advice, roles and audit trail." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: GovernancePage,
});

const impactStyle: Record<string, string> = {
  high: "text-destructive border-destructive/40",
  medium: "text-amber-400 border-amber-400/40",
  low: "text-muted-foreground border-border",
};

function GovernancePage() {
  const qc = useQueryClient();
  const fn = useServerFn(governanceOverview);
  const claimFn = useServerFn(claimAdminRole);
  const { data } = useQuery({ queryKey: ["governance"], queryFn: () => fn(), refetchInterval: 20000 });

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">Cost & governance <SectionHelp title="Cost & governance" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Estimated costs recorded for Delta loads and pipelines, with recommendations and recent activity. These records are not your cloud provider's bill.
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <Card className="p-4">
              <div className="text-xs text-muted-foreground"><Explained label="Recorded cost estimate" help="The sum of costs recorded by Delta. This is not a live cloud invoice or a monthly date-filtered total.">Recorded cost estimate</Explained></div>
              <div className="text-2xl font-semibold mt-1">{formatUsd(data?.total ?? 0)}</div>
            </Card>
            {Object.entries(data?.byProvider ?? {}).map(([p, v]) => (
              <Card key={p} className="p-4">
                <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{p}</div>
                <div className="text-2xl font-semibold mt-1">{formatUsd(v)}</div>
              </Card>
            ))}
          </div>

          <Card className="p-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">By category</div>
            {Object.entries(data?.byCategory ?? {}).map(([c, v]) => (
              <div key={c} className="flex justify-between text-sm border-b border-border/40 py-1.5">
                <span className="capitalize">{c}</span>
                <span className="font-mono">{formatUsd(v)}</span>
              </div>
            ))}
            {Object.keys(data?.byCategory ?? {}).length === 0 && (
              <div className="text-sm text-muted-foreground">No cost records yet.</div>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Optimization recommendations</div>
            {(data?.recommendations ?? []).map((r, i) => (
              <div key={i} className="space-y-1">
                <div className="flex items-center gap-2">
                  <span className={cn("text-[10px] uppercase tracking-widest border rounded px-1.5 py-0.5", impactStyle[r.impact])}>
                    {r.impact}
                  </span>
                  <span className="text-sm font-medium">{r.title}</span>
                </div>
                <div className="text-xs text-muted-foreground">{r.detail}</div>
                <div className="text-xs">{r.action}</div>
              </div>
            ))}
            {(data?.recommendations ?? []).length === 0 && (
              <div className="text-sm text-muted-foreground">Nothing to optimize yet — run a load or a pipeline.</div>
            )}
          </Card>

          <Card className="p-4 space-y-2">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Your assigned roles</div>
            <div className="text-sm">
              {(data?.roles ?? []).length ? (data?.roles ?? []).join(", ") : "No role assigned"}
            </div>
            {(data?.roles ?? []).length === 0 && (
              <Button
                size="sm"
                onClick={async () => {
                  await claimFn();
                  toast.success("You are now the workspace admin");
                  qc.invalidateQueries({ queryKey: ["governance"] });
                }}
              >
                Claim admin role
              </Button>
            )}
          </Card>

          <Card className="p-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">Audit trail</div>
            {(data?.audit ?? []).map((a) => (
              <div key={a.id} className="flex justify-between gap-3 text-xs border-b border-border/40 py-1.5">
                <span title={a.action}>{readableValue(a.action)}</span>
                <span className="text-muted-foreground">{new Date(a.created_at).toLocaleString()}</span>
              </div>
            ))}
            {(data?.audit ?? []).length === 0 && <div className="text-sm text-muted-foreground">No activity yet.</div>}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
