import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  addQualityCheck,
  deletePipeline,
  deleteQualityCheck,
  getPipeline,
  runPipelineNow,
  updateSchedule,
} from "@/lib/platform.functions";
import { describeCron } from "@/lib/pipelines/cron";
import { Diagram } from "@/components/Diagram";
import { pipelineDiagram } from "@/lib/diagrams";
import { cn } from "@/lib/utils";
import { DeployPanel } from "@/components/DeployPanel";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/pipelines/$pipelineId")({
  head: () => ({
    meta: [
      { title: "Pipeline · Delta" },
      { name: "description", content: "Inspect generated SQL, run history, schedule and data-quality checks for this pipeline." },
      { property: "og:title", content: "Pipeline · Delta" },
      { property: "og:description", content: "Generated SQL, run history, schedule and quality checks." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: PipelineDetail,
});

type StepLog = {
  name?: string;
  layer?: string;
  executed?: boolean;
  verified?: boolean;
  externalRef?: string | null;
  engine?: string;
  bytesScanned?: number;
  note?: string | null;
  sql?: string;
};

function PipelineDetail() {
  const { pipelineId } = Route.useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const getFn = useServerFn(getPipeline);
  const runFn = useServerFn(runPipelineNow);
  const scheduleFn = useServerFn(updateSchedule);
  const addCheckFn = useServerFn(addQualityCheck);
  const delCheckFn = useServerFn(deleteQualityCheck);
  const delFn = useServerFn(deletePipeline);

  const { data } = useQuery({
    queryKey: ["pipeline", pipelineId],
    queryFn: () => getFn({ data: { id: pipelineId } }),
    refetchInterval: 8000,
  });

  const [cron, setCron] = useState<string | null>(null);
  const [checkName, setCheckName] = useState("");
  const [checkKind, setCheckKind] = useState("not_null");
  const [checkColumn, setCheckColumn] = useState("");
  const [checkConfig, setCheckConfig] = useState("");

  const pipeline = data?.pipeline;
  const steps = (pipeline?.steps ?? []) as unknown as Array<{ id: string; name: string; layer: string; sql: string; target: { database: string; table: string } }>;
  const cronValue = cron ?? pipeline?.schedule_cron ?? "";
  const lastStepLogs = ((data?.runs ?? [])[0]?.steps ?? []) as unknown as StepLog[];

  const run = useMutation({
    mutationFn: () => runFn({ data: { pipelineId } }),
    onSuccess: (r) => {
      if (r.status === "succeeded") toast.success("Pipeline run succeeded");
      else toast.error(`Run ${r.status}${"error" in r && r.error ? `: ${r.error}` : ""}`);
      qc.invalidateQueries({ queryKey: ["pipeline", pipelineId] });
      qc.invalidateQueries({ queryKey: ["catalog"] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const saveSchedule = useMutation({
    mutationFn: (enabled: boolean) =>
      scheduleFn({ data: { pipelineId, scheduleCron: cronValue || null, enabled } }),
    onSuccess: () => {
      toast.success("Schedule updated");
      qc.invalidateQueries({ queryKey: ["pipeline", pipelineId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const addCheck = useMutation({
    mutationFn: () =>
      addCheckFn({
        data: {
          pipelineId,
          name: checkName || `${checkKind} ${checkColumn}`.trim(),
          kind: checkKind as "not_null",
          columnName: checkColumn || null,
          config: checkConfig ? (JSON.parse(checkConfig) as Record<string, unknown>) : {},
          severity: "error",
        },
      }),
    onSuccess: () => {
      setCheckName("");
      setCheckColumn("");
      setCheckConfig("");
      toast.success("Quality check added");
      qc.invalidateQueries({ queryKey: ["pipeline", pipelineId] });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  if (!pipeline) {
    return (
      <AppShell>
        <div className="p-10 text-sm text-muted-foreground">Loading pipeline…</div>
      </AppShell>
    );
  }

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-2xl font-semibold">{pipeline.name} <SectionHelp title="Pipelines" /></h1>
              <p className="text-sm text-muted-foreground mt-1">
                {pipeline.provider.toUpperCase()} · {pipeline.incremental_mode.replace("_", " ")}
                {pipeline.watermark_column ? ` · watermark ${pipeline.watermark_column}` : ""}
              </p>
            </div>
            <div className="flex gap-2">
              <Button onClick={() => run.mutate()} disabled={run.isPending}>
                {run.isPending ? "Running…" : "Run now"}
              </Button>
              <Button
                variant="ghost"
                onClick={async () => {
                  await delFn({ data: { id: pipelineId } });
                  navigate({ to: "/pipelines" });
                }}
              >
                Delete
              </Button>
            </div>
          </div>

          <Card className="p-4 space-y-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Schedule</div>
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1.5 flex-1 min-w-[200px]">
                <Label htmlFor="detail-cron">Cron (UTC)</Label>
                <Input id="detail-cron" value={cronValue} onChange={(e) => setCron(e.target.value)} placeholder="0 2 * * *" />
              </div>
              <Button onClick={() => saveSchedule.mutate(true)} disabled={!cronValue}>
                Enable
              </Button>
              <Button variant="ghost" onClick={() => saveSchedule.mutate(false)}>
                Pause
              </Button>
            </div>
            <div className="text-xs text-muted-foreground">
              {pipeline.schedule_cron ? describeCron(pipeline.schedule_cron) : "No schedule set"} ·{" "}
              {pipeline.enabled ? "enabled" : "paused"}
              {pipeline.next_run_at ? ` · next ${new Date(pipeline.next_run_at).toLocaleString()}` : ""}
            </div>
          </Card>

          <Card className="p-4 overflow-x-auto">
            <Diagram
              chart={pipelineDiagram({
                provider: pipeline.provider,
                bronze: null,
                steps: steps.map((s) => {
                  const log = lastStepLogs.find((l) => (l.name ?? l.layer) === s.name || l.layer === s.layer);
                  return {
                    name: s.name,
                    layer: s.layer,
                    target: s.target,
                    executed: log?.executed ?? false,
                    verified: log?.verified ?? false,
                    engine: log?.engine,
                  };
                }),
              })}
              title="Pipeline"
            />
            <p className="text-xs text-muted-foreground mt-2">
              Dashed red means the object has not been created in your cloud yet — the SQL exists, the table does not.
            </p>
          </Card>

          <DeployPanel pipelineId={pipelineId} />

          <Card className="p-4 space-y-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Generated SQL</div>
            {steps.map((s) => (
              <div key={s.id} className="space-y-1">
                <div className="text-sm font-medium">
                  {s.name} → {s.target.database}.{s.target.table}
                </div>
                <pre className="text-xs bg-muted/40 rounded-md p-3 overflow-x-auto whitespace-pre-wrap">{s.sql}</pre>
              </div>
            ))}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Data quality checks</div>
            {(data?.checks ?? []).map((c) => (
              <div key={c.id} className="flex items-center justify-between text-sm border-b border-border/40 py-1.5">
                <span>
                  <span className="font-mono text-xs">{c.kind}</span> · {c.name}
                  {c.column_name ? ` (${c.column_name})` : ""}
                </span>
                <button
                  className="text-xs text-muted-foreground hover:text-destructive"
                  onClick={async () => {
                    await delCheckFn({ data: { id: c.id } });
                    qc.invalidateQueries({ queryKey: ["pipeline", pipelineId] });
                  }}
                >
                  Remove
                </button>
              </div>
            ))}
            <div className="grid gap-2 sm:grid-cols-4 items-end">
              <div className="space-y-1.5">
                <Label htmlFor="check-kind">Kind</Label>
                <select
                  id="check-kind"
                  className="w-full h-9 rounded-md bg-background border border-input px-2 text-sm"
                  value={checkKind}
                  onChange={(e) => setCheckKind(e.target.value)}
                >
                  <option value="not_null">No missing values</option>
                  <option value="unique">No duplicate values</option>
                  <option value="accepted_range">Values within a range</option>
                  <option value="row_count_min">Minimum number of records</option>
                  <option value="freshness">Data is recent enough</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="check-column">Column</Label>
                <Input id="check-column" value={checkColumn} onChange={(e) => setCheckColumn(e.target.value)} placeholder="order_id" />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="check-config">Config JSON</Label>
                <Input id="check-config" value={checkConfig} onChange={(e) => setCheckConfig(e.target.value)} placeholder={checkKind === "accepted_range" ? '{"min":0,"max":100}' : checkKind === "freshness" ? '{"maxHours":24}' : checkKind === "row_count_min" ? '{"min":100}' : "{}"} />
              </div>
              <Button onClick={() => addCheck.mutate()} disabled={addCheck.isPending}>
                Add check
              </Button>
            </div>
            <div className="space-y-1.5"><Label htmlFor="check-name">Check name</Label><Input id="check-name" value={checkName} onChange={(e) => setCheckName(e.target.value)} placeholder="Order IDs must be present" /></div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Run history</div>
            {(data?.runs ?? []).map((r) => {
              const stepLogs = (r.steps ?? []) as unknown as StepLog[];
              const results = (data?.results ?? []).filter((q) => q.pipeline_run_id === r.id);
              return (
                <div key={r.id} className="border-b border-border/40 pb-3 space-y-1">
                  <div className="flex items-center justify-between text-sm">
                    <span>{new Date(r.started_at).toLocaleString()} · {r.trigger}</span>
                    <span
                      className={cn(
                        "font-mono text-xs",
                        r.status === "succeeded" ? "text-primary" : r.status === "running" ? "text-amber-400" : "text-destructive",
                      )}
                    >
                      {readableValue(r.status)}
                    </span>
                  </div>
                  {r.error && <div className="text-xs text-destructive">{r.error}</div>}
                  {stepLogs.map((s, i) => (
                    <div key={i} className="text-xs text-muted-foreground">
                      <span className={s.verified ? "text-primary" : "text-amber-400"}>
                        {s.verified ? "created in cloud" : "not created yet"}
                      </span>{" "}
                      · {s.name} ·{" "}
                      {s.executed
                        ? `${s.engine}, ${((s.bytesScanned ?? 0) / 1024 ** 2).toFixed(1)} MB scanned`
                        : (s.note ?? "nothing ran in your cloud account")}
                      {s.externalRef ? ` · ${s.externalRef}` : ""}
                    </div>
                  ))}
                  {results.map((q) => (
                    <div key={q.id} className={cn("text-xs", q.passed ? "text-muted-foreground" : "text-destructive")}>
                      {q.passed ? "PASS" : "FAIL"} · {q.message}
                    </div>
                  ))}
                </div>
              );
            })}
            {(data?.runs ?? []).length === 0 && <div className="text-sm text-muted-foreground">No runs yet.</div>}
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
