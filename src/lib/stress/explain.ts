/**
 * Human explanations for every stress threshold check: which profiling signal
 * produced the number, which rule graded it, and what a breach means.
 */
import type { Check, StressResult } from "@/lib/stress/harness";

export type CheckExplanation = {
  signal: string;
  rule: string;
  detail: string;
};

const UNITS: Record<string, (n: number) => string> = {
  nulls: (n) => `${n}%`,
  dupes: (n) => `${n}%`,
  spread: (n) => `${n}%`,
  costsum: (n) => `${n}%`,
  cost: (n) => `$${n.toLocaleString()}`,
  runtime: (n) => `${n} ms`,
  throughput: (n) => `${n.toLocaleString()} cells/s`,
};

export function formatActual(check: Check): string {
  const f = UNITS[check.id];
  return f ? f(check.actual) : check.actual.toLocaleString();
}

const BASE: Record<string, Omit<CheckExplanation, "detail">> = {
  rows: {
    signal: "profile.rowCount from the CSV parser",
    rule: "Row count must land inside the generator's expected band (base rows plus injected duplicates).",
  },
  columns: {
    signal: "profile.columnCount from the header row",
    rule: "The parsed header must expose at least the schema's declared column count.",
  },
  nulls: {
    signal: "max(columnStats[].nullPct) across profiled columns",
    rule: "The worst column's null rate must match the fixture's injected null pattern within bounds.",
  },
  dupes: {
    signal: "duplicate_rows quality issue ÷ rowCount",
    rule: "Detected verbatim duplicate rate must match the fixture's injected duplicate rate.",
  },
  cardinality: {
    signal: "max(columnStats[].distinct)",
    rule: "The highest-cardinality column must clear the floor, proving high-cardinality detection survives sampling.",
  },
  constant: {
    signal: "count of columns where distinct === 1",
    rule: "Constant (zero-information) columns must not exceed the fixture's allowance.",
  },
  issues: {
    signal: "profile.qualityIssues length",
    rule: "The number of surfaced quality issues must stay inside the expected band — too few means blind spots, too many means noise.",
  },
  cost: {
    signal: "cheapest total from compareAllClouds(storage, scan, compute, etl, egress)",
    rule: "The cheapest monthly estimate must fall inside the fixture's cost band for its scaled data volume.",
  },
  spread: {
    signal: "(dearest − cheapest) ÷ cheapest across AWS, GCP and Azure",
    rule: "Cross-cloud spread must stay under the ceiling; a blowout usually means fixed compute dominates the estimate.",
  },
  costsum: {
    signal: "|Σ(storage, query, compute, etl, egress, overhead) − total| ÷ total",
    rule: "Every cost breakdown must reconcile to its own total within 0.1%.",
  },
  runtime: {
    signal: "wall-clock across generate → profile → clean → cost → SQL → artifacts",
    rule: "End-to-end runtime must stay under the fixture's budget.",
  },
  throughput: {
    signal: "cells ÷ profiling phase seconds",
    rule: "Profiler throughput must stay above the floor so large fixtures remain viable.",
  },
};

export function explainCheck(check: Check, result: StressResult): CheckExplanation {
  const base = BASE[check.id] ?? {
    signal: "stress harness measurement",
    rule: "Measured value graded against the fixture threshold.",
  };
  const verdict = check.passed
    ? `Passed: measured ${formatActual(check)} inside ${check.bound}.`
    : `Failed: measured ${formatActual(check)} outside ${check.bound}.`;

  let context = "";
  switch (check.id) {
    case "nulls":
      context = ` Average null rate across ${result.metrics.columns} columns is ${result.quality.avgNullPct}%.`;
      break;
    case "dupes":
      context = ` ${result.quality.issueCount} quality issue(s) surfaced on ${result.metrics.rows.toLocaleString()} rows.`;
      break;
    case "cardinality":
      context = ` ${result.quality.constantColumns} constant column(s) detected in the same profile.`;
      break;
    case "cost":
    case "spread":
      context = ` Cheapest cloud is ${result.cheapest.toUpperCase()}; spread across clouds is ${result.spreadPct}%.`;
      break;
    case "runtime":
    case "throughput":
      context = ` Profiling phase took ${
        result.metrics.timings.find((t) => t.phase === "profile")?.ms ?? 0
      } ms for ${result.metrics.cells.toLocaleString()} cells.`;
      break;
    default:
      context = "";
  }

  return { ...base, detail: verdict + context };
}

export function summarizeResult(result: StressResult): string {
  const failed = result.checks.filter((c) => !c.passed);
  if (!failed.length) {
    return `All ${result.checks.length} threshold checks passed: quality, cost band, cross-cloud spread, runtime and throughput are inside bounds.`;
  }
  return `${failed.length} of ${result.checks.length} checks failed — ${failed
    .map((c) => `${c.label.toLowerCase()} (${formatActual(c)} vs ${c.bound})`)
    .join("; ")}.`;
}
