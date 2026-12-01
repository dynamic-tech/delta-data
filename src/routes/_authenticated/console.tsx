import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  listDeployments,
  getDeployment,
  refreshDeployment,
  restartDeployment,
  inspectDeployment,
  validateDeployment,
  diagnoseDeployment,
} from "@/lib/deploy.functions";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { RefreshCw, RotateCcw, ExternalLink, Wrench, ShieldCheck, FileCheck2 } from "lucide-react";
import type { LiveResource } from "@/lib/deploy/live";
import { Diagram } from "@/components/Diagram";
import { deploymentDiagram } from "@/lib/diagrams";
import type { ValidationReport } from "@/lib/deploy/validate";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";


type LiveState = LiveResource["state"];

const resourceStateStyle: Record<LiveState, string> = {
  healthy: "text-emerald-400 border-emerald-400/40",
  creating: "text-sky-400 border-sky-400/40",
  missing: "text-destructive border-destructive/40",
  failed: "text-destructive border-destructive/40",
  unknown: "text-muted-foreground border-border",
};

export const Route = createFileRoute("/_authenticated/console")({
  head: () => ({
    meta: [
      { title: "Provider console · Delta" },
      {
        name: "description",
        content: "Every pipeline Delta deployed to your clouds, with live status, step logs, metrics, refresh and restart.",
      },
      { property: "og:title", content: "Provider console · Delta" },
      { property: "og:description", content: "Live status, logs and metrics for each deployed pipeline." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ConsolePage,
});

const statusStyle: Record<string, string> = {
  succeeded: "text-emerald-400 border-emerald-400/40",
  running: "text-sky-400 border-sky-400/40",
  pending: "text-muted-foreground border-border",
  failed: "text-destructive border-destructive/40",
};

const levelStyle: Record<string, string> = {
  error: "text-destructive",
  warn: "text-amber-400",
  info: "text-muted-foreground",
};

function duration(startedAt: string, finishedAt: string | null) {
  const end = finishedAt ? new Date(finishedAt).getTime() : Date.now();
  const ms = Math.max(end - new Date(startedAt).getTime(), 0);
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`;
}

/** How long is left in the one-hour window before the deployment is called failed. */
function verifyCountdown(deadline: string) {
  const ms = new Date(deadline).getTime() - Date.now();
  if (ms <= 0) return "the one-hour window has passed";
  const mins = Math.ceil(ms / 60000);
  return mins >= 60 ? "up to an hour left" : `${mins} min left`;
}

type Diagnosis = { cause: string; steps: string[] };


function ConsolePage() {
  const qc = useQueryClient();
  const listFn = useServerFn(listDeployments);
  const getFn = useServerFn(getDeployment);
  const refreshFn = useServerFn(refreshDeployment);
  const restartFn = useServerFn(restartDeployment);
  const inspectFn = useServerFn(inspectDeployment);
  const validateFn = useServerFn(validateDeployment);
  const diagnoseFn = useServerFn(diagnoseDeployment);

  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [diagnosis, setDiagnosis] = useState<{ id: string; cause: string; steps: string[]; summary: string } | null>(null);
  const [validation, setValidation] = useState<{ id: string; report: ValidationReport; summary: string } | null>(null);

  const { data: deployments, isLoading } = useQuery({
    queryKey: ["deployments"],
    queryFn: () => listFn(),
    refetchInterval: 20000,
  });

  const { data: detail } = useQuery({
    queryKey: ["deployment", selected],
    queryFn: () => getFn({ data: { id: selected! } }),
    enabled: !!selected,
    refetchInterval: 15000,
  });

  // Asks the cloud itself what exists right now — status plus real resource names.
  const {
    data: live,
    isFetching: liveLoading,
    error: liveError,
  } = useQuery({
    queryKey: ["deployment-live", selected],
    queryFn: () => inspectFn({ data: { id: selected! } }),
    enabled: !!selected,
    refetchInterval: 30000,
    retry: false,
  });

  // Keeps polling the provider for every deployment that is still being verified,
  // so the dashboard only turns green once the resources really exist — and turns
  // red by itself once the one-hour window has passed.
  const rows = deployments ?? [];
  const pendingIds = rows.filter((d) => d.status === "running" || d.status === "pending").map((d) => d.id);
  const pollingRef = useRef(false);
  const pendingKey = pendingIds.join(",");
  useEffect(() => {
    if (pendingIds.length === 0) return;
    let cancelled = false;
    const tick = async () => {
      if (pollingRef.current) return;
      pollingRef.current = true;
      try {
        for (const id of pendingIds) {
          if (cancelled) break;
          try {
            await refreshFn({ data: { id } });
          } catch {
            /* keep polling the rest */
          }
        }
        if (!cancelled) {
          await qc.invalidateQueries({ queryKey: ["deployments"] });
          for (const id of pendingIds) {
            await qc.invalidateQueries({ queryKey: ["deployment", id] });
            await qc.invalidateQueries({ queryKey: ["deployment-live", id] });
          }
        }
      } finally {
        pollingRef.current = false;
      }
    };
    void tick();
    const timer = setInterval(() => void tick(), 45000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingKey]);

  async function onRefresh(id: string) {
    setBusy(true);
    try {
      const res = await refreshFn({ data: { id } });
      await qc.invalidateQueries({ queryKey: ["deployments"] });
      await qc.invalidateQueries({ queryKey: ["deployment", id] });
      await qc.invalidateQueries({ queryKey: ["deployment-live", id] });
      toast.success(res.reason ?? "Status refreshed from the provider");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not refresh status");
    } finally {
      setBusy(false);
    }
  }

  async function onRestart(id: string) {
    setBusy(true);
    try {
      const res = await restartFn({ data: { id } });
      await qc.invalidateQueries({ queryKey: ["deployments"] });
      setSelected(res.deploymentId ?? id);
      if (res.status === "failed") toast.error(res.error ?? "The redeployment failed");
      else toast.success(res.status === "succeeded" ? "Redeployed and verified" : "Redeployed — verifying in the provider");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not restart the deployment");
    } finally {
      setBusy(false);
    }
  }

  async function onValidate(id: string) {
    setBusy(true);
    try {
      const res = await validateFn({ data: { deploymentId: id } });
      setValidation({ id, report: { ok: res.ok, checked: res.checked, issues: res.issues }, summary: res.summary });
      if (res.ok) toast.success(res.summary);
      else toast.error(res.summary);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not validate the deployment code");
    } finally {
      setBusy(false);
    }
  }

  async function onDiagnose(id: string) {
    setBusy(true);
    try {
      const res = await diagnoseFn({ data: { id } });
      const d = res.diagnosis as Diagnosis;
      setDiagnosis({ id, cause: d.cause, steps: d.steps, summary: res.summary });
      setValidation({ id, report: { ok: res.validation.ok, checked: res.validation.checked, issues: res.validation.issues }, summary: res.summary });
      toast.success("Diagnosis ready");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not diagnose the deployment");
    } finally {
      setBusy(false);
    }
  }
  const events = detail?.events ?? [];
  const errorEvents = events.filter((e) => e.level === "error").length;
  const recorded = Array.isArray(detail?.deployment?.resources)
    ? (detail!.deployment!.resources as Array<Record<string, unknown>>)
    : [];
  const liveResources = live?.resources ?? [];
  const resources = liveResources.length
    ? liveResources
    : recorded.map((r) => ({
        name: String(r["name"] ?? r["id"] ?? ""),
        type: String(r["type"] ?? r["kind"] ?? "resource"),
        state: String(r["state"] ?? "unknown") as LiveState,
        detail: undefined as string | undefined,
        logicalName: r["logicalName"] ? String(r["logicalName"]) : undefined,
        url: undefined as string | undefined,
      }));

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-5xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">Provider console <SectionHelp title="Provider console" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Everything Delta deployed into your cloud accounts — status, step logs, created resources and timings.
            </p>
          </div>

          {isLoading && <div className="text-sm text-muted-foreground">Loading deployments…</div>}

          {!isLoading && rows.length === 0 && (
            <Card className="p-6 text-sm text-muted-foreground">
              No deployments yet. Finish a load and use “Deploy directly to your cloud” on the{" "}
              <Link to="/runs" className="underline">
                run page
              </Link>
              .
            </Card>
          )}

          <div className="space-y-3">
            {rows.map((d) => (
              <Card key={d.id} className={cn("p-4", selected === d.id && "border-primary")}>
                <div className="flex flex-wrap items-center gap-3">
                  <button className="text-left flex-1 min-w-0" onClick={() => setSelected(selected === d.id ? null : d.id)}>
                    <div className="font-mono text-sm truncate">{d.project_name ?? d.id.slice(0, 8)}</div>
                    <div className="text-xs text-muted-foreground mt-1">
                      {d.provider.toUpperCase()} · {d.mode} · started {new Date(d.started_at).toLocaleString()} ·{" "}
                      {duration(d.started_at, d.finished_at)}
                    </div>
                    <div className="text-xs mt-1">
                      {d.status === "succeeded" && d.verified_at ? (
                        <span className="text-primary inline-flex items-center gap-1">
                          <ShieldCheck className="size-3.5" /> Resources confirmed in {d.provider.toUpperCase()} at{" "}
                          {new Date(d.verified_at).toLocaleTimeString()}
                        </span>
                      ) : d.status === "running" || d.status === "pending" ? (
                        <span className="text-muted-foreground">
                          Waiting for {d.provider.toUpperCase()} to confirm the resources
                          {d.verify_deadline_at ? ` — ${verifyCountdown(d.verify_deadline_at)}` : ""}
                        </span>
                      ) : d.needs_fix ? (
                        <span className="text-destructive">Resources were never confirmed — needs a fix</span>
                      ) : null}
                    </div>
                    {d.error && <div className="text-xs text-destructive mt-1">{d.error}</div>}
                  </button>
                  <span
                    className={cn(
                      "text-[10px] uppercase tracking-widest border rounded px-1.5 py-0.5",
                      statusStyle[d.status] ?? statusStyle["pending"],
                    )}
                  >
                    {d.status === "running" ? "Verifying resources" : readableValue(d.status)}
                  </span>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => onRefresh(d.id)}>
                    <RefreshCw className="size-3.5 mr-1" /> Refresh
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => onValidate(d.id)}>
                    <FileCheck2 className="size-3.5 mr-1" /> Validate code
                  </Button>
                  {(d.needs_fix || d.status === "failed") && (
                    <Button size="sm" disabled={busy} onClick={() => onDiagnose(d.id)}>
                      <Wrench className="size-3.5 mr-1" /> Fix with AI
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => onRestart(d.id)}>
                    <RotateCcw className="size-3.5 mr-1" />{" "}
                    {d.needs_fix || d.status === "failed" ? "Redeploy" : "Restart"}
                  </Button>
                </div>

                {validation?.id === d.id && (
                  <div className="mt-3 rounded-md border border-border/60 p-3 text-xs space-y-1">
                    <div className={validation.report.ok ? "text-primary" : "text-destructive"}>{validation.summary}</div>
                    {validation.report.issues.slice(0, 8).map((i, idx) => (
                      <div key={`${i.file}-${idx}`} className={i.level === "error" ? "text-destructive" : "text-amber-400"}>
                        <span className="font-mono">{i.file}</span> — {i.message}
                      </div>
                    ))}
                  </div>
                )}

                {diagnosis?.id === d.id && (
                  <div className="mt-3 rounded-md border border-border/60 p-3 text-xs space-y-2">
                    <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Suggested fix</div>
                    <div className="text-foreground">{diagnosis.cause}</div>
                    <ol className="list-decimal pl-4 space-y-1 text-muted-foreground">
                      {diagnosis.steps.map((s, idx) => (
                        <li key={idx}>{s}</li>
                      ))}
                    </ol>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => onRestart(d.id)}>
                      <RotateCcw className="size-3.5 mr-1" /> Redeploy now
                    </Button>
                  </div>
                )}


                {selected === d.id && detail && (
                  <div className="mt-4 space-y-4 border-t border-border/60 pt-4">
                    <div className="grid gap-3 sm:grid-cols-4">
                      <Metric label="Steps logged" value={String(events.length)} />
                      <Metric label="Errors" value={String(errorEvents)} />
                      <Metric label="Resources" value={String(resources.length)} />
                      <Metric label="Duration" value={duration(d.started_at, d.finished_at)} />
                    </div>

                    <div className="rounded-md border border-border/60 p-3 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <div className="text-[10px] uppercase tracking-widest text-muted-foreground">
                          Live status in {d.provider.toUpperCase()}
                        </div>
                        {live && (
                          <span
                            className={cn(
                              "text-[10px] font-mono border rounded px-1.5 py-0.5",
                              live.status === "succeeded"
                                ? statusStyle["succeeded"]
                                : live.status === "failed"
                                  ? statusStyle["failed"]
                                  : live.status === "running"
                                    ? statusStyle["running"]
                                    : statusStyle["pending"],
                            )}
                          >
                            {live.providerStatus}
                          </span>
                        )}
                        {liveLoading && <span className="text-xs text-muted-foreground">checking the provider…</span>}
                      </div>
                      {live?.externalRef && (
                        <div className="text-xs font-mono text-muted-foreground break-all">{live.externalRef}</div>
                      )}
                      {!live?.externalRef && detail.deployment?.external_ref && (
                        <div className="text-xs font-mono text-muted-foreground break-all">
                          {detail.deployment.external_ref}
                        </div>
                      )}
                      {live?.unavailable && <div className="text-xs text-amber-400">{live.unavailable}</div>}
                      {live?.detail && <div className="text-xs text-muted-foreground">{live.detail}</div>}
                      {liveError && (
                        <div className="text-xs text-destructive">
                          {liveError instanceof Error ? liveError.message : "Could not read live status."}
                        </div>
                      )}
                      {live && (
                        <div className="text-[10px] text-muted-foreground">
                          Checked {new Date(live.checkedAt).toLocaleTimeString()}
                        </div>
                      )}
                    </div>

                    <div className="overflow-x-auto">
                      <Diagram
                        chart={deploymentDiagram({
                          provider: d.provider,
                          providerStatus: live?.providerStatus ?? d.status,
                          resources: resources.map((r) => ({ name: r.name, type: r.type, state: r.state })),
                        })}
                        title="Deployed objects"
                      />
                      {!liveResources.length && (
                        <p className="text-xs text-amber-400 mt-1">
                          These are Delta's own records, not a live read of your cloud — press Refresh to confirm what
                          exists.
                        </p>
                      )}
                    </div>

                    {resources.length > 0 && (
                      <div>
                        <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">
                          {liveResources.length ? "Resources in your cloud" : "Created resources (recorded)"}
                        </div>
                        <div className="divide-y divide-border/40">
                          {resources.map((r, i) => (
                            <div key={`${r.name}-${i}`} className="py-1.5 flex flex-wrap items-center gap-2">
                              <span className="font-mono text-xs break-all flex-1 min-w-0">{r.name}</span>
                              <span className="text-[10px] font-mono text-muted-foreground">{r.type}</span>
                              {r.logicalName && (
                                <span className="text-[10px] text-muted-foreground">as {r.logicalName}</span>
                              )}
                              <span
                                className={cn(
                                  "text-[10px] uppercase tracking-widest border rounded px-1.5 py-0.5",
                                  resourceStateStyle[r.state] ?? resourceStateStyle.unknown,
                                )}
                                title={r.detail ?? undefined}
                              >
                                {readableValue(r.state)}
                              </span>
                              {r.url && (
                                <a
                                  href={r.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-muted-foreground hover:text-foreground"
                                  aria-label={`Open ${r.name} in the provider console`}
                                >
                                  <ExternalLink className="size-3.5" />
                                </a>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    <div>
                      <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-1">Logs</div>
                      <div className="max-h-72 overflow-y-auto space-y-1">
                        {events.map((e) => (
                          <div key={e.id} className="text-xs font-mono flex gap-2">
                            <span className="text-muted-foreground shrink-0">
                              {new Date(e.created_at).toLocaleTimeString()}
                            </span>
                            <span className="shrink-0 text-muted-foreground">{e.step}</span>
                            <span className={levelStyle[e.level] ?? ""}>{e.message}</span>
                          </div>
                        ))}
                        {events.length === 0 && <div className="text-xs text-muted-foreground">No log lines yet.</div>}
                      </div>
                    </div>
                  </div>
                )}
              </Card>
            ))}
          </div>
        </div>
      </div>
    </AppShell>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-border/60 p-3">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold mt-0.5">{value}</div>
    </div>
  );
}
