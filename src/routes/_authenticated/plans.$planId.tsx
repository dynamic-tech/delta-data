import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { getPlan, savePlanDiagram } from "@/lib/plans.functions";
import { Card } from "@/components/ui/card";
import { Markdown } from "@/components/Markdown";
import { DiagramEditor } from "@/components/Diagram";
import { Button } from "@/components/ui/button";
import { Download } from "lucide-react";
import { toast } from "sonner";
import { Explained, SectionHelp } from "@/components/HelpText";

export const Route = createFileRoute("/_authenticated/plans/$planId")({
  head: () => ({ meta: [
    { title: "Architecture plan details · Delta" },
    { name: "description", content: "Review a Delta plan's architecture diagram, recommendations, estimated costs, and generated files." },
    { property: "og:title", content: "Architecture plan details · Delta" },
    { property: "og:description", content: "Review an architecture diagram, recommendations, estimated costs, and generated files." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: PlanDetailPage,
});

const FALLBACK_DIAGRAM = `flowchart LR
  src[Source dataset] --> bronze[Bronze - raw landing]
  bronze --> silver[Silver - cleansed]
  silver --> gold[Gold - business marts]
  gold --> bi[BI and analytics]`;

/** Pulls the mermaid source out of a markdown block, when there is one. */
function mermaidSource(md: string | null): string {
  if (!md) return "";
  const m = /```mermaid\s*\n([\s\S]*?)```/.exec(md);
  return (m?.[1] ?? "").trim();
}

function PlanDetailPage() {
  const { planId } = Route.useParams();
  const qc = useQueryClient();
  const getFn = useServerFn(getPlan);
  const saveDiagramFn = useServerFn(savePlanDiagram);
  const { data } = useQuery({ queryKey: ["plan", planId], queryFn: () => getFn({ data: { id: planId } }) });
  const saveDiagram = useMutation({
    mutationFn: (diagram: string) => saveDiagramFn({ data: { id: planId, diagram } }),
    onSuccess: () => {
      toast.success("Diagram saved to the plan");
      void qc.invalidateQueries({ queryKey: ["plan", planId] });
    },
    onError: (err: unknown) => toast.error(err instanceof Error ? err.message : String(err)),
  });
  if (!data) {
    return (
      <AppShell>
        <div className="p-8 text-sm text-muted-foreground">Loading plan…</div>
      </AppShell>
    );
  }
  const plan = data.plan as {
    title: string;
    cloud: string;
    pattern: string;
    tier: string;
    rationale: string | null;
    diagram_md: string | null;
    cost_estimate: unknown;
    requirements: unknown;
  };
  const cost = plan.cost_estimate as
    | { total?: number; storage?: number; query?: number; compute?: number; etl?: number; egress?: number; overhead?: number; notes?: string[] }
    | null;

  function download(name: string, content: string) {
    const blob = new Blob([content], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-4xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">{plan.title} <SectionHelp title="Architecture plans" /></h1>
            <div className="mt-1 flex flex-wrap gap-2 text-xs font-mono">
              <span className="px-2 py-0.5 rounded bg-primary/20 text-primary">{plan.cloud.toUpperCase()}</span>
              <span className="px-2 py-0.5 rounded bg-secondary text-secondary-foreground">{plan.pattern}</span>
              <span className="px-2 py-0.5 rounded bg-secondary text-secondary-foreground">{plan.tier}</span>
            </div>
          </div>

          <Card className="p-4">
            <h2 className="text-sm font-semibold text-muted-foreground mb-2">Architecture</h2>
            <DiagramEditor
              title="Architecture"
              chart={mermaidSource(plan.diagram_md) || FALLBACK_DIAGRAM}
              saving={saveDiagram.isPending}
              onSave={async (next) => {
                await saveDiagram.mutateAsync(next);
              }}
            />
            {plan.diagram_md && !mermaidSource(plan.diagram_md) ? (
              <div className="mt-3 border-t border-border/60 pt-3">
                <Markdown>{plan.diagram_md}</Markdown>
              </div>
            ) : null}
          </Card>

          {plan.rationale && (
            <Card className="p-4">
              <h2 className="text-sm font-semibold text-muted-foreground mb-2"><Explained label="Why this architecture" help="The reasoning and trade-offs behind Delta's recommendation, based on the requirements in your conversation.">Why this architecture</Explained></h2>
              <Markdown>{plan.rationale}</Markdown>
            </Card>
          )}

          {cost && (
            <Card className="p-4">
              <h2 className="text-sm font-semibold text-muted-foreground mb-3"><Explained label="Estimated monthly cost (USD)" help="A planning estimate based on the assumptions recorded in this plan. Actual cloud charges depend on usage, region, and provider pricing.">Estimated monthly cost (USD)</Explained></h2>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                {["storage", "query", "compute", "etl", "egress", "overhead"].map((k) => (
                  <div key={k} className="rounded border border-border/60 p-2">
                    <div className="text-[11px] uppercase tracking-wider text-muted-foreground">{k}</div>
                    <div className="font-mono">${(cost[k as keyof typeof cost] as number | undefined)?.toFixed?.(2) ?? "—"}</div>
                  </div>
                ))}
                <div className="rounded border border-primary/60 p-2 bg-primary/5">
                  <div className="text-[11px] uppercase tracking-wider text-primary">total</div>
                  <div className="font-mono text-primary">${cost.total?.toFixed(2) ?? "—"}</div>
                </div>
              </div>
              {cost.notes && (
                <ul className="mt-3 text-xs text-muted-foreground list-disc ml-5 space-y-0.5">
                  {cost.notes.map((n, i) => (
                    <li key={i}>{n}</li>
                  ))}
                </ul>
              )}
            </Card>
          )}

          <Card className="p-4">
            <h2 className="text-sm font-semibold text-muted-foreground mb-3"><Explained label="Generated files" help="Files prepared for this plan. Review them before use; generating or downloading a file does not execute it or deploy resources.">Generated files</Explained></h2>
            {data.artifacts.length === 0 ? (
              <div className="text-sm text-muted-foreground">
                No artifacts yet. Ask Delta in chat to generate SQL DDL, Terraform, Bicep, dbt, or an Airflow DAG for this plan.
              </div>
            ) : (
              <div className="space-y-3">
                {data.artifacts.map((a) => (
                  <div key={a.id} className="border border-border/60 rounded-md">
                    <div className="flex items-center justify-between px-3 py-2 border-b border-border/60 bg-muted/30">
                      <div>
                        <div className="text-sm font-mono">{a.filename}</div>
                        <div className="text-[11px] text-muted-foreground">{a.kind}</div>
                      </div>
                      <Button size="sm" variant="outline" onClick={() => download(a.filename, a.content)}>
                        <Download className="size-3.5 mr-1" /> Download
                      </Button>
                    </div>
                    <pre className="max-h-96 overflow-auto text-xs p-3 font-mono">{a.content}</pre>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
