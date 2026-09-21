import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { getRun } from "@/lib/loads.functions";
import { Card } from "@/components/ui/card";
import { DeployPanel } from "@/components/DeployPanel";
import { Diagram } from "@/components/Diagram";
import { loadDiagram } from "@/lib/diagrams";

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
              {run ? `${run.provider.toUpperCase()} load` : "Load run"}
            </h1>
            <p className="text-sm text-muted-foreground mt-1 font-mono">
              {run ? `${run.status}${run.error ? ` · ${run.error}` : ""}` : "Loading…"}
            </p>
          </div>

          {run && (
            <Card className="p-4 text-sm space-y-1 font-mono">
              {typeof target.location === "string" && <div>location: {target.location}</div>}
              {typeof target.warehouse === "string" && <div>warehouse: {target.warehouse}</div>}
              {typeof target.bucket === "string" && <div>bucket: {target.bucket}</div>}
              {typeof target.database === "string" && <div>database: {target.database}</div>}
              {typeof target.table === "string" && <div>table: {target.table}</div>}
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
                title="What this run created"
              />
            </Card>
          )}

          {run?.status === "succeeded" && <DeployPanel loadRunId={runId} />}

          {typeof target.ddl === "string" && (
            <Card className="p-4">
              <div className="text-xs uppercase tracking-widest text-muted-foreground mb-2">DDL</div>
              <pre className="text-xs overflow-x-auto font-mono whitespace-pre-wrap">{target.ddl}</pre>
            </Card>
          )}

          <Card className="p-4">
            <div className="text-xs uppercase tracking-widest text-muted-foreground mb-2">Event log</div>
            <div className="space-y-1.5">
              {(data?.events ?? []).map((e) => (
                <div key={e.id} className="text-xs font-mono flex gap-3">
                  <span className="text-muted-foreground shrink-0">
                    {new Date(e.created_at).toLocaleTimeString()}
                  </span>
                  <span className="text-primary shrink-0">{e.step}</span>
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
