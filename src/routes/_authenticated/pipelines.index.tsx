import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { listCatalog, listPipelines, createPipeline } from "@/lib/platform.functions";
import { describeCron } from "@/lib/pipelines/cron";
import { SectionHelp } from "@/components/HelpText";

export const Route = createFileRoute("/_authenticated/pipelines/")({
  head: () => ({
    meta: [
      { title: "Medallion pipelines · Delta" },
      {
        name: "description",
        content: "Generate, schedule and run bronze→silver→gold transformation pipelines across AWS, GCP and Azure.",
      },
      { property: "og:title", content: "Medallion pipelines · Delta" },
      { property: "og:description", content: "Generate and schedule bronze, silver and gold transformations." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: PipelinesPage,
});

function PipelinesPage() {
  const qc = useQueryClient();
  const listFn = useServerFn(listPipelines);
  const catalogFn = useServerFn(listCatalog);
  const createFn = useServerFn(createPipeline);

  const { data: pipelines } = useQuery({ queryKey: ["pipelines"], queryFn: () => listFn(), refetchInterval: 15000 });
  const { data: catalog } = useQuery({ queryKey: ["catalog"], queryFn: () => catalogFn() });

  const bronze = (catalog?.objects ?? []).filter((o) => o.layer === "bronze");
  const [source, setSource] = useState("");
  const [name, setName] = useState("");
  const [dedupeKeys, setDedupeKeys] = useState("");
  const [dimensions, setDimensions] = useState("");
  const [measures, setMeasures] = useState("");
  const [cron, setCron] = useState("");

  const create = useMutation({
    mutationFn: async () => {
      if (!source) throw new Error("Pick a bronze table first");
      return createFn({
        data: {
          bronzeObjectId: source,
          name: name || undefined,
          dedupeKeys: dedupeKeys ? dedupeKeys.split(",").map((s) => s.trim()).filter(Boolean) : [],
          dimensions: dimensions ? dimensions.split(",").map((s) => s.trim()).filter(Boolean) : [],
          measures: measures
            ? measures
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
                .map((m) => {
                  const [agg, column] = m.split(":");
                  return {
                    column: (column ?? agg ?? "").trim(),
                    agg: (["sum", "avg", "min", "max", "count", "count_distinct"].includes((agg ?? "").trim())
                      ? (agg ?? "").trim()
                      : "sum") as "sum",
                  };
                })
            : [],
          scheduleCron: cron || null,
        },
      });
    },
    onSuccess: async () => {
      toast.success("Pipeline generated");
      setName("");
      setDedupeKeys("");
      setDimensions("");
      setMeasures("");
      setCron("");
      await qc.invalidateQueries({ queryKey: ["pipelines"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold">Medallion pipelines <SectionHelp title="Pipelines" /></h1>
              <p className="text-sm text-muted-foreground mt-1">
                Move raw data through cleaning and reporting steps. Run your saved pipelines manually or on a schedule.
              </p>
            </div>
            <Button asChild>
              <Link to="/pipelines/new">Build from a dataset</Link>
            </Button>
          </div>


          <Card className="p-4 space-y-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">New pipeline</div>
            <div className="space-y-1.5">
              <Label htmlFor="quick-source" help="Choose an existing raw-data (bronze) table from the catalog. Required before generating this pipeline.">Raw-data source table (required)</Label>
              <select
                id="quick-source"
                className="w-full h-9 rounded-md bg-background border border-input px-2 text-sm"
                value={source}
                onChange={(e) => setSource(e.target.value)}
              >
                <option value="">Select a catalogued bronze table…</option>
                {bronze.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.provider.toUpperCase()} · {o.database_name}.{o.table_name}
                  </option>
                ))}
              </select>
              {bronze.length === 0 && (
                <p className="text-xs text-muted-foreground">
                  No bronze tables yet — execute a load from chat first.
                </p>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="quick-name" help="Enter a recognizable pipeline name, such as Daily order summary. Leave empty to use the generated name.">Pipeline name (optional)</Label>
                <Input id="quick-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Daily order summary" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="quick-keys" help="Enter exact column names separated by commas. Together, these values identify duplicate records. Leave blank to skip duplicate removal.">Duplicate-record columns (optional)</Label>
                <Input id="quick-keys" value={dedupeKeys} onChange={(e) => setDedupeKeys(e.target.value)} placeholder="order_id, customer_id" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="quick-groups" help="Enter exact category column names separated by commas, such as region, month. Reporting calculations are grouped by these columns.">Reporting group columns (optional)</Label>
                <Input id="quick-groups" value={dimensions} onChange={(e) => setDimensions(e.target.value)} placeholder="region, month" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="quick-calculations" help="Enter calculation:column pairs separated by commas. Supported calculations are sum, avg, min, max, count, and count_distinct. For example, sum:amount, avg:quantity.">Reporting calculations (optional)</Label>
                <Input id="quick-calculations" value={measures} onChange={(e) => setMeasures(e.target.value)} placeholder="sum:amount, avg:quantity" />
                <p className="text-xs text-muted-foreground">Format: calculation:column, separated by commas.</p>
              </div>
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="quick-cron" help="Enter five cron fields: minute, hour, day, month, weekday. 0 2 * * * runs daily at 02:00 UTC. Leave blank for manual runs.">Run schedule (UTC, optional)</Label>
                <Input id="quick-cron" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 2 * * *" />
              </div>
            </div>
            <Button onClick={() => create.mutate()} disabled={create.isPending || !source}>
              {create.isPending ? "Generating…" : "Generate pipeline"}
            </Button>
          </Card>

          <div className="space-y-3">
            {(pipelines ?? []).map((p) => (
              <Link key={p.id} to="/pipelines/$pipelineId" params={{ pipelineId: p.id }}>
                <Card className="p-4 hover:border-primary/50 transition-colors">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium truncate">{p.name}</span>
                    <span className="text-[10px] uppercase tracking-widest text-muted-foreground">
                      {p.provider} · {p.incremental_mode.replace("_", " ")}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-1">
                    {p.schedule_cron ? `${describeCron(p.schedule_cron)}${p.enabled ? "" : " (paused)"}` : "Manual runs only"}
                    {p.last_run_at ? ` · last run ${new Date(p.last_run_at).toLocaleString()}` : ""}
                  </div>
                </Card>
              </Link>
            ))}
            {(pipelines ?? []).length === 0 && (
              <div className="text-sm text-muted-foreground">No pipelines yet.</div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
