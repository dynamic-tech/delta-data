import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { getRun } from "@/lib/loads.functions";
import { Card } from "@/components/ui/card";
import { DeployPanel } from "@/components/DeployPanel";
import { Diagram } from "@/components/Diagram";
import { loadDiagram } from "@/lib/diagrams";
import { Explained, SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/runs/$runId")({
  head: () => ({
    meta: [
      { title: "Load run detail · Delta" },
      { name: "description", content: "Step-by-step log of a Delta cloud load execution." },
      { property: "og:title", content: "Load run detail · Delta" },
      { property: "og:description", content: "Step-by-step log of a Delta cloud load execution." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: RunDetail,
});

function RunDetail() {
  const { runId } = Route.useParams();
  const getFn = useServerFn(getRun);
  const { data } = useQuery({
    queryKey: ["run", runId],
    queryFn: () => getFn({ data: { id: runId } }),
    refetchInterval: (q) => ((q.state.data?.run.status ?? "running") === "running" ? 2000 : false),
  });

  const run = data?.run;
  const target = (run?.target ?? {}) as Record<string, unknown>;

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-5">
          <div>
            <h1 className="text-2xl font-semibold">
              {run ? `${run.provider.toUpperCase()} load` : "Load run"} <SectionHelp title="Load runs" />
            </h1>
            <p className="text-sm text-muted-foreground mt-1 font-mono">
              {run ? `${readableValue(run.status)}${run.error ? ` · ${run.error}` : ""}` : "Loading…"}
            </p>
          </div>

          {run && (
            <Card className="p-4 text-sm space-y-2">
              <h2 className="font-semibold">Load destination</h2>
              {typeof target.location === "string" && <div>Storage location: <span className="font-mono break-all">{target.location}</span></div>}
              {typeof target.warehouse === "string" && <div>Warehouse: <span className="font-mono break-all">{target.warehouse}</span></div>}
              {typeof target.bucket === "string" && <div>Storage bucket: <span className="font-mono break-all">{target.bucket}</span></div>}
              {typeof target.database === "string" && <div>Database: <span className="font-mono break-all">{target.database}</span></div>}
              {typeof target.table === "string" && <div>Table: <span className="font-mono break-all">{target.table}</span></div>}
            </Card>
          )}

          {run && (
            <Card className="p-4 overflow-x-auto">
              <Diagram
                chart={loadDiagram({
                  provider: run.provider,
                  location: typeof target.location === "string" ? target.location : null,
                  warehouse:
                    typeof target.database === "string" && typeof target.table === "string"
                      ? `${target.database}.${target.table}`
                      : null,
                  status: run.status,
                })}
                title="Load destination and status"
              />
            </Card>
          )}

          {run?.status === "succeeded" && <DeployPanel loadRunId={runId} />}

          {typeof target.ddl === "string" && (
            <Card className="p-4">
              <div className="text-xs text-muted-foreground mb-2"><Explained label="Table definition SQL" help="SQL that defines the destination table's columns and types. Having this definition does not by itself prove the table was created.">Table definition SQL</Explained></div>
              <pre className="text-xs overflow-x-auto font-mono whitespace-pre-wrap">{target.ddl}</pre>
            </Card>
          )}

          <Card className="p-4">
            <div className="text-xs text-muted-foreground mb-2"><Explained label="Load activity" help="Recorded steps for this load, with local timestamps and the original diagnostic messages. Review failed steps before retrying.">Load activity</Explained></div>
            <div className="space-y-1.5">
              {(data?.events ?? []).map((e) => (
                <div key={e.id} className="text-xs font-mono flex gap-3">
                  <span className="text-muted-foreground shrink-0">
                    {new Date(e.created_at).toLocaleTimeString()}
                  </span>
                  <span className="text-primary shrink-0" title={e.step}>{readableValue(e.step)}</span>
                  <span className={e.level === "error" ? "text-destructive" : e.level === "warn" ? "text-amber-400" : ""}>
                    {e.message}
                  </span>
                </div>
              ))}
              {(data?.events ?? []).length === 0 && <div className="text-sm text-muted-foreground">No events yet.</div>}
            </div>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
