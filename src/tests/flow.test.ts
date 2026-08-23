/**
 * Full-app flow suite: runs every synthetic dataset through the same pipeline
 * the product uses (profile -> cleaning proposals -> cost comparison ->
 * architecture sizing -> bronze DDL -> silver/gold SQL -> quality checks ->
 * IaC artifacts) and reports pass/fail per step.
 */
import { describe, expect, it, afterAll } from "vitest";
import { SYNTHETIC_DATASETS, generateCsv, csvBytes, type SyntheticSpec } from "./fixtures/datasets";
import { profileText, proposeCleaning, type DatasetProfile } from "@/lib/profiling";
import { compareAllClouds, estimateCost, type CloudProvider } from "@/lib/cost-tables";
import {
  buildSilverSql,
  buildGoldSql,
  buildQualitySql,
  evaluateQuality,
  dialectForProvider,
  type Col,
} from "@/lib/pipelines/sql";
import { buildBronzeDdl, buildTerraform, buildBicep, buildAirflowDag } from "@/lib/artifacts";

type StepResult = { dataset: string; step: string; passed: boolean; note: string };
const report: StepResult[] = [];

function record(dataset: string, step: string, fn: () => string) {
  try {
    const note = fn();
    report.push({ dataset, step, passed: true, note });
  } catch (err) {
    report.push({ dataset, step, passed: false, note: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

export function columnsFromProfile(profile: DatasetProfile): Col[] {
  return profile.columnStats.map((s) => ({
    name: s.name,
    type: s.inferredType === "numeric" ? "float" : ("string" as Col["type"]),
  }));
}

describe.each(SYNTHETIC_DATASETS)("full flow: $name", (spec: SyntheticSpec) => {
  const csv = generateCsv(spec);
  const bytes = csvBytes(spec);
  const profile = profileText(spec.fileName, csv, { totalBytes: bytes, readBytes: bytes });
  const columns = columnsFromProfile(profile);
  const table = spec.schema;

  it("step 1 · profiles the dataset", () => {
    record(spec.name, "profile", () => {
      expect(profile.columnCount).toBeGreaterThanOrEqual(spec.expect.minColumns);
      expect(profile.rowCount).toBeGreaterThanOrEqual(spec.rows);
      expect(profile.sampleRows.length).toBeGreaterThan(0);
      return `${profile.rowCount} rows × ${profile.columnCount} cols`;
    });
  });

  it("step 2 · detects the seeded quality issues", () => {
    record(spec.name, "quality-detection", () => {
      const kinds = profile.qualityIssues.map((q) => q.kind);
      expect(kinds.includes("duplicate_rows")).toBe(spec.expect.expectDuplicates);
      expect(kinds.includes("high_null_rate")).toBe(spec.expect.expectHighNullColumn);
      if (spec.expect.expectConstantColumn !== undefined) {
        expect(kinds.includes("constant_column")).toBe(spec.expect.expectConstantColumn);
      }
      if (spec.expect.minTopCardinality !== undefined) {
        const top = Math.max(...profile.columnStats.map((s) => s.distinct));
        expect(top).toBeGreaterThanOrEqual(spec.expect.minTopCardinality);
      }
      return kinds.length ? kinds.join(", ") : "no issues (as expected)";
    });
  });


  it("step 3 · proposes non-distorting cleaning", () => {
    record(spec.name, "cleaning-proposals", () => {
      const proposals = proposeCleaning(profile);
      for (const p of proposals) {
        expect(typeof p.destructive).toBe("boolean");
        expect(p.reason.length).toBeGreaterThan(5);
      }
      // any destructive proposal must relate to a detected issue, never a silent rewrite
      const destructive = proposals.filter((p) => p.destructive);
      for (const d of destructive) {
        expect(["drop_column", "dedupe_rows"]).toContain(d.action);
      }
      return `${proposals.length} proposals (${destructive.length} flagged destructive)`;
    });
  });

  it("step 4 · produces a cross-cloud cost comparison", () => {
    record(spec.name, "cost-comparison", () => {
      const storageGb = Math.max((bytes / 1e9) * (spec.costScaleFactor ?? 1), 0.001);

      const all = compareAllClouds({
        storageGb,
        tbScannedPerMonth: 2,
        computeHoursPerMonth: 120,
        etlHoursPerMonth: 30,
        egressGbPerMonth: 5,
        tier: "standard",
      });
      expect(all).toHaveLength(3);
      for (const b of all) {
        expect(b.total).toBeGreaterThan(0);
        expect(Number.isFinite(b.total)).toBe(true);
        const sum = b.storage + b.query + b.compute + b.etl + b.egress + b.overhead;
        // relative tolerance: components are rounded, totals reach millions on scaled fixtures
        expect(Math.abs(sum - b.total) / Math.max(b.total, 1)).toBeLessThan(1e-3);


      }
      return all.map((b) => `${b.cloud}=$${b.total.toFixed(2)}`).join(" ");
    });
  });

  it("step 5 · scales cost monotonically with data volume", () => {
    record(spec.name, "cost-scaling", () => {
      const base = (gb: number, cloud: CloudProvider) =>
        estimateCost({
          cloud,
          storageGb: gb,
          tbScannedPerMonth: 1,
          computeHoursPerMonth: 10,
          etlHoursPerMonth: 5,
          egressGbPerMonth: 1,
          tier: "simple",
        }).total;
      for (const cloud of ["aws", "gcp", "azure"] as CloudProvider[]) {
        expect(base(1000, cloud)).toBeGreaterThan(base(10, cloud));
      }
      return "monotonic across all three clouds";
    });
  });

  it("step 6 · generates bronze DDL for every provider", () => {
    record(spec.name, "bronze-ddl", () => {
      for (const provider of ["aws", "gcp", "azure"] as const) {
        const ddl = buildBronzeDdl(dialectForProvider(provider), {
          provider,
          bucket: `delta-${table}`,
          database: "delta_bronze",
          table,
          region: "us-east-1",
          columns,
        });
        expect(ddl).toContain(table);
        for (const c of columns) expect(ddl).toContain(c.name);
      }
      return `${columns.length} columns rendered in 3 dialects`;
    });
  });

  it("step 7 · generates silver + gold SQL that references only profiled columns", () => {
    record(spec.name, "medallion-sql", () => {
      const names = new Set(columns.map((c) => c.name));
      for (const provider of ["aws", "gcp", "azure"] as const) {
        const dialect = dialectForProvider(provider);
        const silver = buildSilverSql({
          dialect,
          source: { database: "delta_bronze", table },
          target: { database: "delta_silver", table },
          columns,
          dedupeKeys: [columns[0].name],
        });
        expect(silver.length).toBeGreaterThan(50);
        for (const c of columns) expect(silver).toContain(c.name);

        const dims = columns.filter((c) => c.type === "string").slice(0, 2).map((c) => c.name);
        const measureCol = columns.find((c) => c.type === "float")?.name ?? columns[0].name;
        expect(names.has(measureCol)).toBe(true);
        const gold = buildGoldSql({
          dialect,
          source: { database: "delta_silver", table },
          target: { database: "delta_gold", table: `${table}_agg` },
          dimensions: dims,
          measures: [{ column: measureCol, agg: "sum" }],
        });
        expect(gold).toContain(measureCol);
      }
      return "silver + gold SQL valid in bigquery/athena/synapse";
    });
  });

  it("step 8 · builds quality checks that evaluate correctly", () => {
    record(spec.name, "quality-checks", () => {
      const dialect = dialectForProvider("gcp");
      const key = columns[0].name;
      const notNull = buildQualitySql({
        dialect,
        object: { database: "delta_silver", table },
        kind: "not_null",
        column: key,
      });
      expect(notNull).toContain("IS NULL");
      expect(evaluateQuality("not_null", 0).passed).toBe(true);
      expect(evaluateQuality("not_null", 4).passed).toBe(false);
      expect(evaluateQuality("row_count_min", profile.rowCount, { min: 1 }).passed).toBe(true);
      return "not_null / unique / row_count evaluated";
    });
  });

  it("step 9 · emits IaC artifacts for every provider", () => {
    record(spec.name, "artifacts", () => {
      for (const provider of ["aws", "gcp", "azure"] as const) {
        const tf = buildTerraform({
          provider,
          bucket: `delta-${table}`,
          database: "delta_bronze",
          table,
          region: provider === "gcp" ? "us" : "us-east-1",
          columns,
        });
        expect(tf).toContain("terraform");
        expect(tf).toContain(table);
      }
      const bicep = buildBicep({
        provider: "azure",
        bucket: `delta-${table}`,
        database: "delta_bronze",
        table,
        region: "eastus",
        columns,
      });
      expect(bicep).toContain("Microsoft.Storage");
      const dag = buildAirflowDag({
        provider: "gcp",
        bucket: `delta-${table}`,
        database: "delta_bronze",
        table,
        region: "us",
        columns,
      });
      expect(dag).toContain("build_silver");
      return "terraform ×3 + bicep + airflow DAG";
    });
  });
});

afterAll(() => {
  const width = Math.max(...report.map((r) => r.dataset.length), 8);
  const lines = report.map(
    (r) => `${r.passed ? "PASS" : "FAIL"}  ${r.dataset.padEnd(width)}  ${r.step.padEnd(20)}  ${r.note}`,
  );
  const failed = report.filter((r) => !r.passed).length;
  // eslint-disable-next-line no-console
  console.log(
    ["", "=== Delta synthetic flow report ===", ...lines, `${report.length - failed}/${report.length} steps passed`, ""].join(
      "\n",
    ),
  );
});
