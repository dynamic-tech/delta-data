import { createFileRoute, Link } from "@tanstack/react-router";
import { Fragment, useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Tooltip as UiTooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { SYNTHETIC_DATASETS, type SyntheticSpec } from "@/tests/fixtures/datasets";
import { runStressFixture, type StressResult } from "@/lib/stress/harness";
import { downloadStressReport } from "@/lib/stress/report";
import { downloadStressCsv } from "@/lib/stress/csv";
import { explainCheck, formatActual, summarizeResult } from "@/lib/stress/explain";
import { listStressRuns, saveStressRun, type StressRun } from "@/lib/stress/history";
import { DEFAULT_ALERT_CONFIG, evaluateStressAlerts, type AlertConfig, type StressAlert } from "@/lib/stress/alerts";
import { AlertTriangle, Info } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { Explained, SectionHelp } from "@/components/HelpText";
import { Label } from "@/components/ui/label";
import { fieldGuides, findGuide } from "@/lib/ui-guidance";


export const Route = createFileRoute("/_authenticated/stress")({
  head: () => ({
    meta: [
      { title: "Stress lab · Delta" },
      {
        name: "description",
        content:
          "Run synthetic stress fixtures through Delta's profiling, quality and cost pipeline, grade them against thresholds, and export a PDF report.",
      },
      { property: "og:title", content: "Stress lab · Delta" },
      {
        property: "og:description",
        content: "Pass/fail outcomes, quality metrics, runtime and cross-cloud cost deltas for every synthetic fixture.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: StressPage,
});

type Overrides = {
  rowScale: number;
  nullRate: number;
  duplicateRate: number;
  cardinalityScale: number;
  skewExponent: number;
  costScaleFactor: number;
};

const DEFAULTS: Overrides = {
  rowScale: 1,
  nullRate: 0.2,
  duplicateRate: 0.05,
  cardinalityScale: 1,
  skewExponent: 1,
  costScaleFactor: 1,
};

function applyOverrides(spec: SyntheticSpec, o: Overrides): SyntheticSpec {
  const rows = Math.max(50, Math.round(spec.rows * o.rowScale));
  return {
    ...spec,
    name: `${spec.name} · tuned`,
    rows,
    nullRate: o.nullRate,
    duplicateRate: o.duplicateRate,
    cardinalityScale: o.cardinalityScale,
    skewExponent: o.skewExponent,
    costScaleFactor: (spec.costScaleFactor ?? 1) * o.costScaleFactor,
    // tuned runs are exploratory: keep structural bounds, relax the seeded ones
    thresholds: {
      ...(spec.thresholds ?? {}),
      minRows: rows,
      maxRows: Math.ceil(rows * (1 + o.duplicateRate) * 1.2) + 25,
      minMaxNullPct: 0,
      maxMaxNullPct: 100,
      minDuplicatePct: 0,
      maxDuplicatePct: 100,
      minCheapestUsd: 1,
      maxCheapestUsd: 5e9,
      maxSpreadPct: 1000,
    },
    expect: { ...spec.expect, minTopCardinality: undefined },
  };
}

const COLORS = { aws: "hsl(28 90% 58%)", gcp: "hsl(210 90% 60%)", azure: "hsl(190 80% 45%)" };

function StressPage() {
  const [tuned, setTuned] = useState(false);
  const [o, setO] = useState<Overrides>(DEFAULTS);
  const [results, setResults] = useState<StressResult[] | null>(null);
  const [running, setRunning] = useState(false);
  const [openFixture, setOpenFixture] = useState<string | null>(null);
  const [runs, setRuns] = useState<StressRun[]>([]);
  const [baselineId, setBaselineId] = useState<string>("");
  const [alertConfig, setAlertConfig] = useState<AlertConfig>(DEFAULT_ALERT_CONFIG);
  const [alerts, setAlerts] = useState<StressAlert[] | null>(null);

  useEffect(() => {
    const list = listStressRuns();
    setRuns(list);
    if (list[0]) setBaselineId(list[0].id);
  }, []);

  const specs = useMemo(
    () => (tuned ? SYNTHETIC_DATASETS.map((s) => applyOverrides(s, o)) : SYNTHETIC_DATASETS),
    [tuned, o],
  );

  function run() {
    setRunning(true);
    // yield a frame so the button state paints before the synchronous harness runs
    setTimeout(() => {
      try {
        const out = specs.map(runStressFixture);
        setResults(out);

        const baseline = runs.find((r) => r.id === baselineId) ?? null;
        const raised = evaluateStressAlerts(out, baseline, alertConfig);
        setAlerts(raised);

        const saved = saveStressRun({ tuned, params: tuned ? { ...o } : null, results: out });
        const list = listStressRuns();
        setRuns(list);
        if (!baselineId) setBaselineId(saved.id);

        const failed = out.filter((r) => !r.passed).length;
        if (failed) toast.error(`${failed} of ${out.length} fixtures breached a threshold`);
        else if (raised.length) toast.warning(`${raised.length} alert(s) vs baseline`);
        else toast.success(`${out.length} fixtures passed every threshold`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Stress run failed");
      } finally {
        setRunning(false);
      }
    }, 30);
  }


  const summary = useMemo(() => {
    if (!results) return null;
    const checks = results.flatMap((r) => r.checks);
    return {
      fixtures: results.length,
      passing: results.filter((r) => r.passed).length,
      checks: checks.length,
      checksPassing: checks.filter((c) => c.passed).length,
      runtimeMs: +results.reduce((a, r) => a + r.metrics.totalMs, 0).toFixed(1),
      rows: results.reduce((a, r) => a + r.metrics.rows, 0),
      cells: results.reduce((a, r) => a + r.metrics.cells, 0),
      cheapestTotal: results.reduce((a, r) => a + Math.min(...r.costs.map((c) => c.total)), 0),
      dearestTotal: results.reduce((a, r) => a + Math.max(...r.costs.map((c) => c.total)), 0),
    };
  }, [results]);

  const costChart = useMemo(
    () =>
      (results ?? []).map((r) => ({
        name: r.fileName.replace(".csv", ""),
        aws: r.costs.find((c) => c.cloud === "aws")?.total ?? 0,
        gcp: r.costs.find((c) => c.cloud === "gcp")?.total ?? 0,
        azure: r.costs.find((c) => c.cloud === "azure")?.total ?? 0,
      })),
    [results],
  );

  const qualityChart = useMemo(
    () =>
      (results ?? []).map((r) => ({
        name: r.fileName.replace(".csv", ""),
        "max null %": r.quality.maxNullPct,
        "duplicate %": r.quality.duplicatePct,
        "runtime ms": r.metrics.totalMs,
      })),
    [results],
  );

  return (
    <AppShell>
     <TooltipProvider delayDuration={150}>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-6xl mx-auto space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold">Stress lab <SectionHelp title="Stress lab" /></h1>
              <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
                Test generated datasets through Delta's profiling, cleaning, cost estimation, and code generation steps. Review each test's checks and processing time.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button onClick={run} disabled={running}>
                {running ? "Running…" : "Run stress suite"}
              </Button>
              <Button
                variant="outline"
                disabled={!results}
                onClick={() => results && downloadStressReport(results).then(() => toast.success("PDF report downloaded"))}
              >
                Download PDF report
              </Button>
              <Button
                variant="outline"
                disabled={!results}
                onClick={() => {
                  if (!results) return;
                  downloadStressCsv(results);
                  toast.success("CSV results downloaded");
                }}
              >
                Download CSV
              </Button>
              <Button asChild variant="ghost">
                <Link to="/stress-compare">Compare runs</Link>
              </Button>
            </div>

          </div>

          <Card className="p-4 space-y-4">
            <div className="flex flex-wrap items-end gap-4 justify-between">
              <div className="min-w-56 flex-1 space-y-2">
                <Label htmlFor="stress-baseline">Alert baseline</Label>
                <Select value={baselineId} onValueChange={setBaselineId}>
                  <SelectTrigger id="stress-baseline">
                    <SelectValue placeholder={runs.length ? "Select a baseline run" : "No previous runs recorded"} />
                  </SelectTrigger>
                  <SelectContent>
                    {runs.map((r) => (
                      <SelectItem key={r.id} value={r.id}>
                        {r.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="min-w-48 flex-1">
                <Knob
                  label="Cost delta tolerance"
                  value={alertConfig.costTolerancePct}
                  min={1}
                  max={200}
                  step={1}
                  format={(v) => `±${v.toFixed(0)}%`}
                  onChange={(v) => setAlertConfig({ ...alertConfig, costTolerancePct: v })}
                />
              </div>
              <div className="min-w-48 flex-1">
                <Knob
                  label="Runtime regression tolerance"
                  value={alertConfig.runtimeTolerancePct}
                  min={5}
                  max={500}
                  step={5}
                  format={(v) => `+${v.toFixed(0)}%`}
                  onChange={(v) => setAlertConfig({ ...alertConfig, runtimeTolerancePct: v })}
                />
              </div>
            </div>

            {alerts && alerts.length === 0 && (
              <div className="text-xs text-emerald-500">
                No alerts: every fixture passed its thresholds and stayed inside the configured tolerances.
              </div>
            )}
            {alerts && alerts.length > 0 && (
              <div className="space-y-2">
                {alerts.map((a) => (
                  <div
                    key={a.id}
                    className={cn(
                      "flex gap-3 rounded-md border p-3 text-xs",
                      a.severity === "critical"
                        ? "border-destructive/50 bg-destructive/10"
                        : "border-amber-500/40 bg-amber-500/10",
                    )}
                  >
                    <AlertTriangle
                      className={cn("size-4 shrink-0", a.severity === "critical" ? "text-destructive" : "text-amber-500")}
                    />
                    <div>
                      <div className="font-medium">{a.title}</div>
                      <div className="text-muted-foreground mt-0.5">{a.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>



          <Card className="p-4 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <div className="text-sm font-medium">Test data settings</div>
                <div className="text-xs text-muted-foreground">
                  Adjust the size, missing values, duplicates, and value distribution of the generated test datasets.
                </div>
              </div>
              <div className="flex items-center gap-2">
                <span className="text-xs text-muted-foreground">Use custom settings</span>
                <Switch checked={tuned} onCheckedChange={setTuned} aria-label="Use tuned parameters" />
              </div>
            </div>
            <div className={cn("grid gap-5 sm:grid-cols-2 lg:grid-cols-3", !tuned && "opacity-50 pointer-events-none")}>
              <Knob label="Null rate" value={o.nullRate} min={0} max={1} step={0.01} format={(v) => `${(v * 100).toFixed(0)}%`}
                onChange={(v) => setO({ ...o, nullRate: v })} />
              <Knob label="Duplicate rate" value={o.duplicateRate} min={0} max={1} step={0.01} format={(v) => `${(v * 100).toFixed(0)}%`}
                onChange={(v) => setO({ ...o, duplicateRate: v })} />
              <Knob label="Cardinality scale" value={o.cardinalityScale} min={0.05} max={50} step={0.05} format={(v) => `${v.toFixed(2)}×`}
                onChange={(v) => setO({ ...o, cardinalityScale: v })} />
              <Knob label="Skew exponent" value={o.skewExponent} min={0} max={4} step={0.1} format={(v) => v.toFixed(1)}
                onChange={(v) => setO({ ...o, skewExponent: v })} />
              <Knob label="Row scale" value={o.rowScale} min={0.1} max={20} step={0.1} format={(v) => `${v.toFixed(1)}×`}
                onChange={(v) => setO({ ...o, rowScale: v })} />
              <Knob label="Cost scale factor" value={o.costScaleFactor} min={1} max={1000} step={1} format={(v) => `${v.toFixed(0)}×`}
                onChange={(v) => setO({ ...o, costScaleFactor: v })} />
            </div>
            {tuned && (
              <div className="space-y-2"><p className="text-xs text-muted-foreground">Custom runs use relaxed test thresholds. A passing result does not confirm compliance with your workspace governance rules.</p><Button variant="ghost" size="sm" onClick={() => setO(DEFAULTS)}>Reset test settings</Button></div>
            )}
          </Card>

          {summary && (
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Test datasets passing" value={`${summary.passing}/${summary.fixtures}`} tone={summary.passing === summary.fixtures ? "good" : "bad"} />
              <Stat label="Threshold checks" value={`${summary.checksPassing}/${summary.checks}`} tone={summary.checksPassing === summary.checks ? "good" : "bad"} />
              <Stat label="Suite runtime" value={`${summary.runtimeMs} ms`} sub={`${summary.cells.toLocaleString()} cells profiled`} />
              <Stat
                label="Monthly estimate range (USD)"
                value={`$${summary.cheapestTotal.toFixed(0)} → $${summary.dearestTotal.toFixed(0)}`}
                sub={`+${(((summary.dearestTotal - summary.cheapestTotal) / Math.max(summary.cheapestTotal, 1)) * 100).toFixed(0)}% worst-case`}
              />
            </div>
          )}

          {results && (
            <>
              <div className="grid gap-4 lg:grid-cols-2">
                <Card className="p-4">
                  <div className="text-sm font-medium mb-3">Monthly estimate by cloud (USD)</div>
                  <div className="h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={costChart} margin={{ left: 4, right: 8, top: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-20} textAnchor="end" height={60} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <Tooltip formatter={(v: number) => `$${v.toLocaleString()}`} />
                        <Legend />
                        <Bar dataKey="aws" fill={COLORS.aws} />
                        <Bar dataKey="gcp" fill={COLORS.gcp} />
                        <Bar dataKey="azure" fill={COLORS.azure} />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
                <Card className="p-4">
                  <div className="text-sm font-medium mb-3">Quality & runtime metrics</div>
                  <div className="h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={qualityChart} margin={{ left: 4, right: 8, top: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-20} textAnchor="end" height={60} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <Tooltip />
                        <Legend />
                        <Bar dataKey="max null %" fill="hsl(45 90% 55%)" />
                        <Bar dataKey="duplicate %" fill="hsl(0 70% 55%)" />
                        <Bar dataKey="runtime ms" fill="hsl(150 60% 45%)" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              </div>

              <Card className="p-0 overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Fixture</TableHead>
                      <TableHead className="text-right">Rows</TableHead>
                      <TableHead className="text-right">Cols</TableHead>
                      <TableHead className="text-right">Max null %</TableHead>
                      <TableHead className="text-right">Dupe %</TableHead>
                      <TableHead className="text-right">Top card.</TableHead>
                      <TableHead className="text-right">Runtime</TableHead>
                      <TableHead className="text-right">Cheapest</TableHead>
                      <TableHead className="text-right">Spread</TableHead>
                      <TableHead className="text-right">Result</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {results.map((r) => (
                      <Fragment key={r.fileName}>
                        <TableRow
                          className="cursor-pointer"
                          onClick={() => setOpenFixture(openFixture === r.fileName ? null : r.fileName)}
                        >
                          <TableCell className="font-medium">{r.fixture}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.metrics.rows.toLocaleString()}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.metrics.columns}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.quality.maxNullPct.toFixed(1)}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.quality.duplicatePct.toFixed(1)}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.quality.topCardinality.toLocaleString()}</TableCell>
                          <TableCell className="text-right tabular-nums">{r.metrics.totalMs.toFixed(1)} ms</TableCell>
                          <TableCell className="text-right tabular-nums">
                            {r.cheapest} ${Math.min(...r.costs.map((c) => c.total)).toLocaleString()}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">+{r.spreadPct}%</TableCell>
                          <TableCell className="text-right">
                            <Badge variant={r.passed ? "secondary" : "destructive"}>{r.passed ? "Passed" : "Failed"}</Badge>
                          </TableCell>
                        </TableRow>
                        {openFixture === r.fileName && (
                          <TableRow>
                            <TableCell colSpan={10} className="bg-muted/30">
                              <div className="text-xs mb-3 flex items-start gap-2">
                                <Info className="size-3.5 mt-0.5 shrink-0 text-muted-foreground" />
                                <span className={r.passed ? "text-muted-foreground" : "text-destructive"}>
                                  {summarizeResult(r)}
                                </span>
                              </div>
                              <div className="grid gap-4 md:grid-cols-2 py-2">
                                <div>
                                  <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">
                                    Threshold checks
                                  </div>
                                  <div className="space-y-1">
                                    {r.checks.map((c) => {
                                      const ex = explainCheck(c, r);
                                      return (
                                        <UiTooltip key={c.id}>
                                          <TooltipTrigger asChild>
                                            <div className="flex items-center justify-between text-xs gap-3 rounded px-1 py-0.5 hover:bg-muted cursor-help">
                                              <span className={c.passed ? "text-muted-foreground" : "text-destructive"}>
                                                {c.label}
                                              </span>
                                              <span className="tabular-nums">
                                                {formatActual(c)}{" "}
                                                <span className="text-muted-foreground">({c.bound})</span>{" "}
                                                <span className={c.passed ? "text-emerald-500" : "text-destructive"}>
                                                  {c.passed ? "✓" : "✕"}
                                                </span>
                                              </span>
                                            </div>
                                          </TooltipTrigger>
                                          <TooltipContent side="right" className="max-w-sm space-y-1 text-xs">
                                            <div className="font-medium">{ex.detail}</div>
                                            <div className="text-muted-foreground">Signal: {ex.signal}</div>
                                            <div className="text-muted-foreground">Rule: {ex.rule}</div>
                                          </TooltipContent>
                                        </UiTooltip>
                                      );
                                    })}
                                  </div>
                                  <div className="mt-3 space-y-1 text-[11px] text-muted-foreground">
                                    <div className="text-[10px] uppercase tracking-widest mb-1">Profiling signals</div>
                                    <div>Average missing values: {r.quality.avgNullPct}% · most incomplete column: {r.quality.maxNullPct}%</div>
                                    <div>
                                      {r.quality.constantColumns} constant · {r.quality.numericColumns} numeric ·{" "}
                                      {r.quality.issueCount} issue(s)
                                    </div>
                                    <div>
                                      {r.quality.safeProposals} safe / {r.quality.destructiveProposals} destructive cleaning
                                      proposals
                                    </div>
                                  </div>
                                </div>

                                <div className="space-y-4">
                                  <div>
                                    <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">
                                      Cost deltas
                                    </div>
                                    {r.costs.map((c) => (
                                      <div key={c.cloud} className="flex justify-between text-xs">
                                        <span className="uppercase text-muted-foreground">{c.cloud}</span>
                                        <span className="tabular-nums">
                                          ${c.total.toLocaleString()}{" "}
                                          {c.deltaVsCheapestUsd === 0 ? (
                                            <span className="text-emerald-500">cheapest</span>
                                          ) : (
                                            <span className="text-muted-foreground">
                                              +${c.deltaVsCheapestUsd.toLocaleString()} (+{c.deltaVsCheapestPct}%)
                                            </span>
                                          )}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                  <div>
                                    <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">
                                      Runtime & resources
                                    </div>
                                    {r.metrics.timings.map((t) => (
                                      <div key={t.phase} className="flex justify-between text-xs">
                                        <span className="text-muted-foreground">{t.phase}</span>
                                        <span className="tabular-nums">{t.ms.toFixed(2)} ms</span>
                                      </div>
                                    ))}
                                    <div className="flex justify-between text-xs">
                                      <span className="text-muted-foreground">throughput</span>
                                      <span className="tabular-nums">{r.metrics.cellsPerSecond.toLocaleString()} cells/s</span>
                                    </div>
                                    <div className="flex justify-between text-xs">
                                      <span className="text-muted-foreground">fixture size</span>
                                      <span className="tabular-nums">{r.metrics.peakStringMb.toFixed(3)} MB</span>
                                    </div>
                                  </div>
                                </div>
                              </div>
                            </TableCell>
                          </TableRow>
                        )}
                      </Fragment>
                    ))}
                  </TableBody>
                </Table>
              </Card>
            </>
          )}

          {!results && (
            <Card className="p-10 text-center text-sm text-muted-foreground">
              Run the suite to see pass/fail outcomes, quality metrics, runtime and cross-cloud cost deltas.
            </Card>
          )}
        </div>
      </div>
     </TooltipProvider>
    </AppShell>

  );
}

function Knob({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format: (v: number) => string;
  onChange: (v: number) => void;
}) {
  const guide = findGuide(label, fieldGuides);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2 text-xs">
        <span className="min-w-0 text-muted-foreground">{guide ? <Explained label={guide.label} help={guide.help}>{guide.label}</Explained> : label}</span>
        <span className="shrink-0 tabular-nums">{format(value)}</span>
      </div>
      <Slider value={[value]} min={min} max={max} step={step} onValueChange={(v) => { if (v[0] !== undefined) onChange(v[0]); }} aria-label={guide?.label ?? label} />
    </div>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <Card className="p-4">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div
        className={cn(
          "text-2xl font-semibold mt-1",
          tone === "good" && "text-emerald-500",
          tone === "bad" && "text-destructive",
        )}
      >
        {value}
      </div>
      {sub && <div className="text-xs text-muted-foreground mt-1">{sub}</div>}
    </Card>
  );
}
