/**
 * Alerting for stress runs: threshold breaches in the new run, plus cost and
 * runtime regressions against a baseline run beyond a configurable tolerance.
 */
import type { StressResult } from "@/lib/stress/harness";
import type { StressRun } from "@/lib/stress/history";

export type StressAlert = {
  id: string;
  severity: "critical" | "warning";
  title: string;
  detail: string;
};

export type AlertConfig = {
  /** percent change in cheapest monthly cost that triggers an alert */
  costTolerancePct: number;
  /** percent change in suite runtime that triggers an alert */
  runtimeTolerancePct: number;
};

export const DEFAULT_ALERT_CONFIG: AlertConfig = { costTolerancePct: 10, runtimeTolerancePct: 50 };

const cheapestOf = (r: StressResult) => Math.min(...r.costs.map((c) => c.total));
const pctChange = (from: number, to: number) => ((to - from) / Math.max(Math.abs(from), 1e-9)) * 100;

export function evaluateStressAlerts(
  results: StressResult[],
  baseline: StressRun | null,
  config: AlertConfig = DEFAULT_ALERT_CONFIG,
): StressAlert[] {
  const alerts: StressAlert[] = [];

  for (const r of results) {
    const failed = r.checks.filter((c) => !c.passed);
    if (failed.length) {
      alerts.push({
        id: `fail:${r.fileName}`,
        severity: "critical",
        title: `${r.fixture} breached ${failed.length} threshold${failed.length > 1 ? "s" : ""}`,
        detail: failed.map((c) => `${c.label} = ${c.actual} (bound ${c.bound})`).join(" · "),
      });
    }
  }

  if (baseline) {
    const prev = new Map(baseline.results.map((r) => [r.fileName, r]));

    for (const r of results) {
      const b = prev.get(r.fileName);
      if (!b) {
        alerts.push({
          id: `new:${r.fileName}`,
          severity: "warning",
          title: `${r.fixture} has no baseline`,
          detail: "This fixture is not present in the selected baseline run, so no delta could be computed.",
        });
        continue;
      }
      const delta = pctChange(cheapestOf(b), cheapestOf(r));
      if (Math.abs(delta) > config.costTolerancePct) {
        alerts.push({
          id: `cost:${r.fileName}`,
          severity: Math.abs(delta) > config.costTolerancePct * 3 ? "critical" : "warning",
          title: `${r.fixture} cheapest cost moved ${delta > 0 ? "+" : ""}${delta.toFixed(1)}%`,
          detail: `$${cheapestOf(b).toLocaleString()} → $${cheapestOf(r).toLocaleString()} (tolerance ±${config.costTolerancePct}%).`,
        });
      }
      const rt = pctChange(b.metrics.totalMs, r.metrics.totalMs);
      if (rt > config.runtimeTolerancePct) {
        alerts.push({
          id: `runtime:${r.fileName}`,
          severity: "warning",
          title: `${r.fixture} runtime regressed +${rt.toFixed(0)}%`,
          detail: `${b.metrics.totalMs} ms → ${r.metrics.totalMs} ms (tolerance +${config.runtimeTolerancePct}%).`,
        });
      }
      if (b.passed && !r.passed) {
        alerts.push({
          id: `regress:${r.fileName}`,
          severity: "critical",
          title: `${r.fixture} regressed from PASS to FAIL`,
          detail: "This fixture passed every threshold in the baseline run.",
        });
      }
    }

    const baseSuite = baseline.results.reduce((a, r) => a + cheapestOf(r), 0);
    const newSuite = results.reduce((a, r) => a + cheapestOf(r), 0);
    const suiteDelta = pctChange(baseSuite, newSuite);
    if (Math.abs(suiteDelta) > config.costTolerancePct) {
      alerts.push({
        id: "cost:suite",
        severity: "warning",
        title: `Suite cost moved ${suiteDelta > 0 ? "+" : ""}${suiteDelta.toFixed(1)}% vs baseline`,
        detail: `$${baseSuite.toLocaleString()} → $${newSuite.toLocaleString()} across ${results.length} fixtures.`,
      });
    }
  }

  return alerts;
}
