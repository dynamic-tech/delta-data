import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { listRuns } from "@/lib/loads.functions";
import { Card } from "@/components/ui/card";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/runs/")({
  head: () => ({
    meta: [
      { title: "Load runs · Delta" },
      { name: "description", content: "Track every dataset load Delta has executed into AWS, GCP, or Azure." },
      { property: "og:title", content: "Load runs · Delta" },
      { property: "og:description", content: "Track every dataset load Delta has executed into your cloud." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: RunsPage,
});

const statusColor: Record<string, string> = {
  succeeded: "text-primary",
  failed: "text-destructive",
  running: "text-amber-400",
  pending: "text-muted-foreground",
};

function RunsPage() {
  const listFn = useServerFn(listRuns);
  const { data: runs } = useQuery({ queryKey: ["runs"], queryFn: () => listFn(), refetchInterval: 5000 });

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-4">
          <div>
            <h1 className="text-2xl font-semibold">Load runs <SectionHelp title="Load runs" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Track dataset loads into your connected cloud accounts and review their outcomes.
            </p>
          </div>
          {(runs ?? []).map((r) => (
            <Link key={r.id} to="/runs/$runId" params={{ runId: r.id }}>
              <Card className="p-4 hover:border-primary/50 transition-colors">
                <div className="flex items-center justify-between">
                  <div className="font-mono text-sm">{r.provider.toUpperCase()}</div>
                  <div className={`text-xs ${statusColor[r.status] ?? ""}`}>{readableValue(r.status)}</div>
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  {new Date(r.started_at).toLocaleString()}
                  {r.error ? ` · ${r.error.slice(0, 90)}` : ""}
                </div>
              </Card>
            </Link>
          ))}
          {(runs ?? []).length === 0 && <div className="text-sm text-muted-foreground">No load runs yet.</div>}
        </div>
      </div>
    </AppShell>
  );
}
