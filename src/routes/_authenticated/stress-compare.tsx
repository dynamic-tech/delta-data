import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { listStressRuns, runTotals, type StressRun } from "@/lib/stress/history";
import type { StressResult } from "@/lib/stress/harness";
import { cn } from "@/lib/utils";
import { SectionHelp } from "@/components/HelpText";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/_authenticated/stress-compare")({
  head: () => ({
    meta: [
      { title: "Compare stress runs · Delta" },
      {
        name: "description",
        content:
          "Compare two Delta stress runs side by side: quality metrics, cross-cloud cost deltas, profiler runtime and threshold regressions.",
      },
      { property: "og:title", content: "Compare stress runs · Delta" },
      {
        property: "og:description",
        content: "Side-by-side diff of quality, cost and runtime between any two recorded stress runs.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ComparePage,
});

const cheapestOf = (r: StressResult) => Math.min(...r.costs.map((c) => c.total));
const pct = (from: number, to: number) => (from === 0 ? (to === 0 ? 0 : 100) : ((to - from) / Math.abs(from)) * 100);

function Delta({ value, unit = "%", invert }: { value: number; unit?: string; invert?: boolean }) {
  const neutral = Math.abs(value) < 0.05;
  const good = invert ? value < 0 : value > 0;
  return (
    <span
      className={cn(
        "tabular-nums",
        neutral ? "text-muted-foreground" : good ? "text-emerald-500" : "text-destructive",
      )}
    >
      {neutral ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(1)}${unit}`}
    </span>
  );
}

function ComparePage() {
  const [runs, setRuns] = useState<StressRun[]>([]);
  const [aId, setAId] = useState<string>("");
  const [bId, setBId] = useState<string>("");

  useEffect(() => {
    const list = listStressRuns();
    setRuns(list);
    if (list[1]) setAId(list[1].id);
    if (list[0]) setBId(list[0].id);
  }, []);

  const a = runs.find((r) => r.id === aId) ?? null;
  const b = runs.find((r) => r.id === bId) ?? null;

  const rows = useMemo(() => {
    if (!a || !b) return [];
    const names = Array.from(new Set([...a.results.map((r) => r.fileName), ...b.results.map((r) => r.fileName)]));
    return names.map((name) => {
      const ra = a.results.find((r) => r.fileName === name) ?? null;
      const rb = b.results.find((r) => r.fileName === name) ?? null;
      return { name, fixture: ra?.fixture ?? rb?.fixture ?? name, a: ra, b: rb };
    });
  }, [a, b]);

  const chart = useMemo(
    () =>
      rows
        .filter((r) => r.a && r.b)
        .map((r) => ({
          name: r.name.replace(".csv", ""),
          "baseline $": +cheapestOf(r.a!).toFixed(2),
          "candidate $": +cheapestOf(r.b!).toFixed(2),
        })),
    [rows],
  );

  const ta = a ? runTotals(a) : null;
  const tb = b ? runTotals(b) : null;

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-6xl mx-auto space-y-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold">Compare stress runs <SectionHelp title="Compare stress runs" /></h1>
              <p className="text-sm text-muted-foreground mt-1 max-w-2xl">
                Compare data quality, estimated costs, and processing time between two saved test runs. Values read baseline (A) → comparison (B); signed percentages show relative change, not percentage-point change.
              </p>
            </div>
            <Button asChild variant="outline">
              <Link to="/stress">Back to stress lab</Link>
            </Button>
          </div>

          {runs.length < 2 ? (
            <Card className="p-10 text-center text-sm text-muted-foreground">
              Record at least two runs in the stress lab to compare them.
            </Card>
          ) : (
            <>
              <Card className="p-4 grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="compare-baseline">Baseline run</Label>
                  <Select value={aId} onValueChange={setAId}>
                    <SelectTrigger id="compare-baseline">
                      <SelectValue placeholder="Select a run" />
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
                <div className="space-y-2">
                  <Label htmlFor="compare-candidate">Candidate run</Label>
                  <Select value={bId} onValueChange={setBId}>
                    <SelectTrigger id="compare-candidate">
                      <SelectValue placeholder="Select a run" />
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
              </Card>

              {ta && tb && (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <SummaryCard
                    label="Test datasets passing"
                    a={`${ta.passing}/${ta.fixtures}`}
                    b={`${tb.passing}/${tb.fixtures}`}
                    delta={<Delta value={pct(ta.passing, tb.passing)} />}
                  />
                  <SummaryCard
                    label="Threshold checks"
                    a={`${ta.checksPassing}/${ta.checks}`}
                    b={`${tb.checksPassing}/${tb.checks}`}
                    delta={<Delta value={pct(ta.checksPassing, tb.checksPassing)} />}
                  />
                  <SummaryCard
                    label="Suite runtime"
                    a={`${ta.runtimeMs} ms`}
                    b={`${tb.runtimeMs} ms`}
                    delta={<Delta value={pct(ta.runtimeMs, tb.runtimeMs)} invert />}
                  />
                  <SummaryCard
                    label="Cheapest suite cost"
                    a={`$${ta.cheapestTotal.toFixed(0)}`}
                    b={`$${tb.cheapestTotal.toFixed(0)}`}
                    delta={<Delta value={pct(ta.cheapestTotal, tb.cheapestTotal)} invert />}
                  />
                </div>
              )}

              {chart.length > 0 && (
                <Card className="p-4">
                  <div className="text-sm font-medium mb-3">Cheapest monthly estimate per fixture (USD)</div>
                  <div className="h-72">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={chart} margin={{ left: 4, right: 8, top: 8 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="name" tick={{ fontSize: 10 }} interval={0} angle={-20} textAnchor="end" height={60} />
                        <YAxis tick={{ fontSize: 10 }} />
                        <Tooltip formatter={(v: number) => `$${v.toLocaleString()}`} />
                        <Legend />
                        <Bar dataKey="baseline $" fill="hsl(210 90% 60%)" />
                        <Bar dataKey="candidate $" fill="hsl(28 90% 58%)" />
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </Card>
              )}

              <Card className="p-0 overflow-hidden">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Fixture</TableHead>
                      <TableHead className="text-right">Max null % (A → B)</TableHead>
                      <TableHead className="text-right">Dupe % (A → B)</TableHead>
                      <TableHead className="text-right">Top card.</TableHead>
                      <TableHead className="text-right">Runtime</TableHead>
                      <TableHead className="text-right">Cheapest cost</TableHead>
                      <TableHead className="text-right">Spread</TableHead>
                      <TableHead className="text-right">Result</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((row) => {
                      if (!row.a || !row.b) {
                        return (
                          <TableRow key={row.name}>
                            <TableCell className="font-medium">{row.fixture}</TableCell>
                            <TableCell colSpan={7} className="text-xs text-muted-foreground">
                              Present in only one run — no comparison available.
                            </TableCell>
                          </TableRow>
                        );
                      }
                      const ra = row.a;
                      const rb = row.b;
                      return (
                        <TableRow key={row.name}>
                          <TableCell className="font-medium">{row.fixture}</TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {ra.quality.maxNullPct.toFixed(1)} → {rb.quality.maxNullPct.toFixed(1)}{" "}
                            <Delta value={pct(ra.quality.maxNullPct, rb.quality.maxNullPct)} invert />
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {ra.quality.duplicatePct.toFixed(1)} → {rb.quality.duplicatePct.toFixed(1)}{" "}
                            <Delta value={pct(ra.quality.duplicatePct, rb.quality.duplicatePct)} invert />
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {ra.quality.topCardinality.toLocaleString()} → {rb.quality.topCardinality.toLocaleString()}
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {ra.metrics.totalMs.toFixed(0)} → {rb.metrics.totalMs.toFixed(0)} ms{" "}
                            <Delta value={pct(ra.metrics.totalMs, rb.metrics.totalMs)} invert />
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            ${cheapestOf(ra).toLocaleString()} → ${cheapestOf(rb).toLocaleString()}{" "}
                            <Delta value={pct(cheapestOf(ra), cheapestOf(rb))} invert />
                          </TableCell>
                          <TableCell className="text-right text-xs tabular-nums">
                            {ra.spreadPct}% → {rb.spreadPct}%
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex justify-end gap-1">
                              <Badge variant={ra.passed ? "secondary" : "destructive"}>{ra.passed ? "Passed" : "Failed"}</Badge>
                              <span className="text-muted-foreground text-xs">→</span>
                              <Badge variant={rb.passed ? "secondary" : "destructive"}>{rb.passed ? "Passed" : "Failed"}</Badge>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </Card>
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}

function SummaryCard({ label, a, b, delta }: { label: string; a: string; b: string; delta: React.ReactNode }) {
  return (
    <Card className="p-4">
      <div className="text-[10px] uppercase tracking-widest text-muted-foreground">{label}</div>
      <div className="text-lg font-semibold mt-1 tabular-nums">
        {a} <span className="text-muted-foreground">→</span> {b}
      </div>
      <div className="text-xs mt-1">{delta}</div>
    </Card>
  );
}
