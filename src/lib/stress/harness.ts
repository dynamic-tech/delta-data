/**
 * Pure stress harness. Runs a synthetic fixture through the exact pipeline the
 * product uses (generate -> profile -> clean -> cost -> SQL -> artifacts),
 * measures runtime/resource metrics per phase, and grades every measurement
 * against the fixture's explicit thresholds.
 *
 * No browser or server APIs: used by the Vitest suites AND the Stress Lab UI.
 */
import {
  generateCsv,
  type SyntheticSpec,
  type StressThresholds,
  defaultThresholds,
} from "@/tests/fixtures/datasets";
import { profileText, proposeCleaning, type DatasetProfile } from "@/lib/profiling";
import { compareAllClouds, type CloudProvider, type CostBreakdown } from "@/lib/cost-tables";
import { buildSilverSql, buildGoldSql, dialectForProvider, type Col } from "@/lib/pipelines/sql";
import { buildBronzeDdl, buildTerraform, buildBicep, buildAirflowDag } from "@/lib/artifacts";

export type Check = {
  id: string;
  label: string;
  passed: boolean;
  actual: number;
  bound: string;
};

export type PhaseTiming = { phase: string; ms: number };

export type StressMetrics = {
  rows: number;
  columns: number;
  bytes: number;
  cells: number;
  /** cells profiled per second */
  cellsPerSecond: number;
  /** peak transient string size held during the run, MB */
  peakStringMb: number;
  generatedSqlChars: number;
  generatedArtifactChars: number;
  totalMs: number;
  timings: PhaseTiming[];
};

export type QualityMetrics = {
  avgNullPct: number;
  maxNullPct: number;
  duplicatePct: number;
  topCardinality: number;
  constantColumns: number;
  numericColumns: number;
  issueCount: number;
  destructiveProposals: number;
  safeProposals: number;
};

export type CostRow = CostBreakdown & { deltaVsCheapestUsd: number; deltaVsCheapestPct: number };

export type StressResult = {
  fixture: string;
  fileName: string;
  schema: string;
  passed: boolean;
  metrics: StressMetrics;
  quality: QualityMetrics;
  costs: CostRow[];
  cheapest: CloudProvider;
  spreadPct: number;
  checks: Check[];
  profile: DatasetProfile;
};

export function columnsFromProfile(profile: DatasetProfile): Col[] {
  return profile.columnStats.map((s) => ({
    name: s.name,
    type: s.inferredType === "numeric" ? "float" : ("string" as Col["type"]),
  }));
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

function check(id: string, label: string, actual: number, bound: string, passed: boolean): Check {
  const tidyBound = bound.replace(/\d+\.\d{3,}/g, (m) => String(+Number(m).toFixed(2)));
  return { id, label, actual: Number.isFinite(actual) ? +actual.toFixed(4) : 0, bound: tidyBound, passed };
}

export function runStressFixture(spec: SyntheticSpec): StressResult {
  const thresholds: StressThresholds = { ...defaultThresholds(spec), ...(spec.thresholds ?? {}) };
  const timings: PhaseTiming[] = [];
  const t0 = now();

  let t = now();
  const csv = generateCsv(spec);
  timings.push({ phase: "generate", ms: now() - t });
  const bytes = new TextEncoder().encode(csv).byteLength;

  t = now();
  const profile = profileText(spec.fileName, csv, { totalBytes: bytes, readBytes: bytes });
  timings.push({ phase: "profile", ms: now() - t });

  t = now();
  const proposals = proposeCleaning(profile);
  timings.push({ phase: "cleaning", ms: now() - t });

  const columns = columnsFromProfile(profile);
  const table = spec.schema;

  t = now();
  const storageGb = Math.max((bytes / 1e9) * (spec.costScaleFactor ?? 1), 0.001);
  const breakdowns = compareAllClouds({
    storageGb,
    tbScannedPerMonth: 2 * (spec.costScaleFactor ? 40 : 1),
    computeHoursPerMonth: 120,
    etlHoursPerMonth: 30,
    egressGbPerMonth: 5,
    tier: "standard",
  });
  timings.push({ phase: "cost", ms: now() - t });

  const cheapestTotal = Math.min(...breakdowns.map((b) => b.total));
  const dearestTotal = Math.max(...breakdowns.map((b) => b.total));
  const cheapest = (breakdowns.find((b) => b.total === cheapestTotal)?.cloud ?? "aws") as CloudProvider;
  const costs: CostRow[] = breakdowns.map((b) => ({
    ...b,
    deltaVsCheapestUsd: +(b.total - cheapestTotal).toFixed(2),
    deltaVsCheapestPct: +(((b.total - cheapestTotal) / Math.max(cheapestTotal, 1e-9)) * 100).toFixed(2),
  }));
  const spreadPct = +(((dearestTotal - cheapestTotal) / Math.max(cheapestTotal, 1e-9)) * 100).toFixed(2);

  t = now();
  let sqlChars = 0;
  for (const provider of ["aws", "gcp", "azure"] as const) {
    const dialect = dialectForProvider(provider);
    sqlChars += buildSilverSql({
      dialect,
      source: { database: "delta_bronze", table },
      target: { database: "delta_silver", table },
      columns,
      dedupeKeys: [columns[0].name],
    }).length;
    const dims = columns.filter((c) => c.type === "string").slice(0, 2).map((c) => c.name);
    const measure = columns.find((c) => c.type === "float")?.name ?? columns[0].name;
    sqlChars += buildGoldSql({
      dialect,
      source: { database: "delta_silver", table },
      target: { database: "delta_gold", table: `${table}_agg` },
      dimensions: dims,
      measures: [{ column: measure, agg: "sum" }],
    }).length;
  }
  timings.push({ phase: "sql", ms: now() - t });

  t = now();
  let artifactChars = 0;
  for (const provider of ["aws", "gcp", "azure"] as const) {
    const artifactSpec = {
      provider,
      bucket: `delta-${table}`,
      database: "delta_bronze",
      table,
      region: provider === "gcp" ? "us" : "us-east-1",
      columns,
    };
    artifactChars += buildTerraform(artifactSpec).length;
    artifactChars += buildBronzeDdl(dialectForProvider(provider), artifactSpec).length;
  }
  artifactChars += buildBicep({
    provider: "azure",
    bucket: `delta-${table}`,
    database: "delta_bronze",
    table,
    region: "eastus",
    columns,
  }).length;
  artifactChars += buildAirflowDag({
    provider: "gcp",
    bucket: `delta-${table}`,
    database: "delta_bronze",
    table,
    region: "us",
    columns,
  }).length;
  timings.push({ phase: "artifacts", ms: now() - t });

  const totalMs = now() - t0;

  // quality metrics
  const nullPcts = profile.columnStats.map((s) => s.nullPct);
  const dupIssue = profile.qualityIssues.find((q) => q.kind === "duplicate_rows");
  const duplicatePct = profile.rowCount
    ? +((((dupIssue?.value as number) ?? 0) / profile.rowCount) * 100).toFixed(2)
    : 0;
  const quality: QualityMetrics = {
    avgNullPct: nullPcts.length ? +(nullPcts.reduce((a, b) => a + b, 0) / nullPcts.length).toFixed(2) : 0,
    maxNullPct: nullPcts.length ? +Math.max(...nullPcts).toFixed(2) : 0,
    duplicatePct,
    topCardinality: profile.columnStats.length ? Math.max(...profile.columnStats.map((s) => s.distinct)) : 0,
    constantColumns: profile.columnStats.filter((s) => s.distinct === 1).length,
    numericColumns: profile.columnStats.filter((s) => s.inferredType === "numeric").length,
    issueCount: profile.qualityIssues.length,
    destructiveProposals: proposals.filter((p) => p.destructive).length,
    safeProposals: proposals.filter((p) => !p.destructive).length,
  };

  const metrics: StressMetrics = {
    rows: profile.rowCount,
    columns: profile.columnCount,
    bytes,
    cells: profile.rowCount * profile.columnCount,
    cellsPerSecond: Math.round(
      (profile.rowCount * profile.columnCount) /
        Math.max((timings.find((x) => x.phase === "profile")?.ms ?? 1) / 1000, 1e-6),
    ),
    peakStringMb: +(bytes / 1024 / 1024).toFixed(3),
    generatedSqlChars: sqlChars,
    generatedArtifactChars: artifactChars,
    totalMs: +totalMs.toFixed(2),
    timings: timings.map((x) => ({ phase: x.phase, ms: +x.ms.toFixed(2) })),
  };

  const checks: Check[] = [
    check("rows", "Row count within expected band", metrics.rows,
      `${thresholds.minRows}–${thresholds.maxRows}`,
      metrics.rows >= thresholds.minRows && metrics.rows <= thresholds.maxRows),
    check("columns", "Column count", metrics.columns, `>= ${thresholds.minColumns}`,
      metrics.columns >= thresholds.minColumns),
    check("nulls", "Worst-column null rate", quality.maxNullPct,
      `${thresholds.minMaxNullPct}–${thresholds.maxMaxNullPct}%`,
      quality.maxNullPct >= thresholds.minMaxNullPct && quality.maxNullPct <= thresholds.maxMaxNullPct),
    check("dupes", "Duplicate row rate", quality.duplicatePct,
      `${thresholds.minDuplicatePct}–${thresholds.maxDuplicatePct}%`,
      quality.duplicatePct >= thresholds.minDuplicatePct && quality.duplicatePct <= thresholds.maxDuplicatePct),
    check("cardinality", "Top column cardinality", quality.topCardinality,
      `>= ${thresholds.minTopCardinality}`, quality.topCardinality >= thresholds.minTopCardinality),
    check("constant", "Constant columns detected", quality.constantColumns,
      `<= ${thresholds.maxConstantColumns}`, quality.constantColumns <= thresholds.maxConstantColumns),
    check("issues", "Quality issues surfaced", quality.issueCount,
      `${thresholds.minIssues}–${thresholds.maxIssues}`,
      quality.issueCount >= thresholds.minIssues && quality.issueCount <= thresholds.maxIssues),
    check("cost", "Cheapest monthly estimate", cheapestTotal,
      `$${thresholds.minCheapestUsd}–$${thresholds.maxCheapestUsd}`,
      cheapestTotal >= thresholds.minCheapestUsd && cheapestTotal <= thresholds.maxCheapestUsd),
    check("spread", "Cross-cloud cost spread", spreadPct, `<= ${thresholds.maxSpreadPct}%`,
      spreadPct <= thresholds.maxSpreadPct),
    check("costsum", "Cost components reconcile to total", maxCostDrift(breakdowns), "<= 0.1%",
      maxCostDrift(breakdowns) <= 0.1),
    check("runtime", "End-to-end runtime", metrics.totalMs, `<= ${thresholds.maxRuntimeMs} ms`,
      metrics.totalMs <= thresholds.maxRuntimeMs),
    check("throughput", "Profiling throughput", metrics.cellsPerSecond,
      `>= ${thresholds.minCellsPerSecond} cells/s`, metrics.cellsPerSecond >= thresholds.minCellsPerSecond),
  ];

  return {
    fixture: spec.name,
    fileName: spec.fileName,
    schema: spec.schema,
    passed: checks.every((c) => c.passed),
    metrics,
    quality,
    costs,
    cheapest,
    spreadPct,
    checks,
    profile,
  };
}

function maxCostDrift(breakdowns: CostBreakdown[]): number {
  return +Math.max(
    ...breakdowns.map((b) => {
      const sum = b.storage + b.query + b.compute + b.etl + b.egress + b.overhead;
      return (Math.abs(sum - b.total) / Math.max(b.total, 1)) * 100;
    }),
  ).toFixed(4);
}

export function runStressSuite(specs: SyntheticSpec[]): StressResult[] {
  return specs.map(runStressFixture);
}
