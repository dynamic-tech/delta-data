/**
 * CSV export of a stress run: one row per fixture check plus per-fixture
 * quality metrics, thresholds, pass/fail status and per-cloud cost breakdowns.
 */
import type { StressResult } from "@/lib/stress/harness";

function esc(v: string | number | boolean): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const HEADERS = [
  "fixture",
  "file_name",
  "schema",
  "fixture_result",
  "rows",
  "columns",
  "bytes",
  "cells",
  "runtime_ms",
  "cells_per_second",
  "avg_null_pct",
  "max_null_pct",
  "duplicate_pct",
  "top_cardinality",
  "constant_columns",
  "numeric_columns",
  "issue_count",
  "cheapest_cloud",
  "cheapest_total_usd",
  "dearest_total_usd",
  "spread_pct",
  "aws_total_usd",
  "gcp_total_usd",
  "azure_total_usd",
  "aws_delta_vs_cheapest_usd",
  "gcp_delta_vs_cheapest_usd",
  "azure_delta_vs_cheapest_usd",
  "check_id",
  "check_label",
  "check_actual",
  "check_threshold",
  "check_status",
];

export function buildStressCsv(results: StressResult[]): string {
  const lines = [HEADERS.join(",")];
  for (const r of results) {
    const cost = (cloud: string) => r.costs.find((c) => c.cloud === cloud);
    const cheapestTotal = Math.min(...r.costs.map((c) => c.total));
    const dearestTotal = Math.max(...r.costs.map((c) => c.total));
    const base = [
      r.fixture,
      r.fileName,
      r.schema,
      r.passed ? "PASS" : "FAIL",
      r.metrics.rows,
      r.metrics.columns,
      r.metrics.bytes,
      r.metrics.cells,
      r.metrics.totalMs,
      r.metrics.cellsPerSecond,
      r.quality.avgNullPct,
      r.quality.maxNullPct,
      r.quality.duplicatePct,
      r.quality.topCardinality,
      r.quality.constantColumns,
      r.quality.numericColumns,
      r.quality.issueCount,
      r.cheapest,
      cheapestTotal,
      dearestTotal,
      r.spreadPct,
      cost("aws")?.total ?? 0,
      cost("gcp")?.total ?? 0,
      cost("azure")?.total ?? 0,
      cost("aws")?.deltaVsCheapestUsd ?? 0,
      cost("gcp")?.deltaVsCheapestUsd ?? 0,
      cost("azure")?.deltaVsCheapestUsd ?? 0,
    ];
    for (const c of r.checks) {
      lines.push([...base, c.id, c.label, c.actual, c.bound, c.passed ? "PASS" : "FAIL"].map(esc).join(","));
    }
  }
  return lines.join("\n");
}

export function downloadStressCsv(results: StressResult[], fileName = "delta-stress-results.csv") {
  const blob = new Blob([buildStressCsv(results)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  URL.revokeObjectURL(url);
}
