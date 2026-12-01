import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { listPlans } from "@/lib/plans.functions";
import { Card } from "@/components/ui/card";
import { formatDistanceToNow } from "date-fns";
import { SectionHelp } from "@/components/HelpText";

export const Route = createFileRoute("/_authenticated/plans/")({
  head: () => ({ meta: [
    { title: "Architecture plans · Delta" },
    { name: "description", content: "Review saved Delta data architecture plans, recommendations, and cloud cost estimates." },
    { property: "og:title", content: "Architecture plans · Delta" },
    { property: "og:description", content: "Review saved data architecture plans, recommendations, and cloud cost estimates." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: PlansListPage,
});

function PlansListPage() {
  const listFn = useServerFn(listPlans);
  const { data: plans } = useQuery({ queryKey: ["plans"], queryFn: () => listFn() });
  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-4xl mx-auto">
          <h1 className="text-2xl font-semibold mb-1">Architecture plans <SectionHelp title="Architecture plans" /></h1>
          <p className="text-sm text-muted-foreground mb-6">
            Every plan Delta has saved during your conversations.
          </p>
          <div className="grid gap-3">
            {(plans ?? []).map((p) => {
              const cost =
                (p.cost_estimate as { total?: number } | null)?.total ??
                null;
              return (
                <Link key={p.id} to="/plans/$planId" params={{ planId: p.id }}>
                  <Card className="p-4 hover:border-primary/60 transition-colors">
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <div className="font-medium">{p.title}</div>
                        <div className="text-xs text-muted-foreground font-mono mt-0.5">
                          {p.cloud.toUpperCase()} · {p.pattern} · {p.tier}
                        </div>
                      </div>
                      <div className="text-right">
                        {cost !== null && (
                          <div className="text-sm text-primary font-mono">${cost.toLocaleString()}/mo</div>
                        )}
                        <div className="text-[11px] text-muted-foreground">
                          {formatDistanceToNow(new Date(p.created_at), { addSuffix: true })}
                        </div>
                      </div>
                    </div>
                  </Card>
                </Link>
              );
            })}
            {(plans ?? []).length === 0 && (
              <div className="text-sm text-muted-foreground">
                No plans yet. Start a chat and ask Delta to design an architecture.
              </div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
