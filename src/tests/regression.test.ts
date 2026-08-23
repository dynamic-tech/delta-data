/**
 * Regression suite. Snapshots the deterministic outputs of the platform —
 * generated SQL, IaC artifacts, profiles and cost breakdowns — for every
 * synthetic dataset. Any change to a generator, pricing table or profiler
 * shows up as a snapshot diff instead of slipping into production silently.
 */
import { describe, expect, it } from "vitest";
import { SYNTHETIC_DATASETS, generateCsv, csvBytes } from "./fixtures/datasets";
import { profileText } from "@/lib/profiling";
import { compareAllClouds } from "@/lib/cost-tables";
import { buildSilverSql, buildGoldSql, buildQualitySql, dialectForProvider, type Col } from "@/lib/pipelines/sql";
import { buildBronzeDdl, buildTerraform, buildBicep, buildAirflowDag } from "@/lib/artifacts";

const PROVIDERS = ["aws", "gcp", "azure"] as const;

function fixtureArtifacts(specIndex: number) {
  const spec = SYNTHETIC_DATASETS[specIndex];
  const csv = generateCsv(spec);
  const bytes = csvBytes(spec);
  const profile = profileText(spec.fileName, csv, { totalBytes: bytes, readBytes: bytes });
  const columns: Col[] = profile.columnStats.map((s) => ({
    name: s.name,
    type: s.inferredType === "numeric" ? "float" : "string",
  }));
  return { spec, csv, bytes, profile, columns };
}

describe.each(SYNTHETIC_DATASETS.map((_, i) => i))("regression · dataset %i", (i) => {
  const { spec, csv, bytes, profile, columns } = fixtureArtifacts(i);
  const table = spec.schema;

  it("fixture bytes are stable", () => {
    expect({ fileName: spec.fileName, bytes, lines: csv.trimEnd().split("\n").length }).toMatchSnapshot();
  });

  it("profile is stable", () => {
    expect({
      rowCount: profile.rowCount,
      columnCount: profile.columnCount,
      columnStats: profile.columnStats.map((s) => ({
        name: s.name,
        inferredType: s.inferredType,
        nullPct: Math.round(s.nullPct * 10) / 10,
      })),
      qualityIssues: profile.qualityIssues.map((q) => ({ column: q.column ?? null, kind: q.kind })),
    }).toMatchSnapshot();
  });

  it("cost breakdown is stable", () => {
    const breakdowns = compareAllClouds({
      storageGb: Math.max((bytes / 1e9) * (spec.costScaleFactor ?? 1), 0.001),

      tbScannedPerMonth: 2,
      computeHoursPerMonth: 120,
      etlHoursPerMonth: 30,
      egressGbPerMonth: 5,
      tier: "standard",
    }).map((b) => ({
      cloud: b.cloud,
      storage: +b.storage.toFixed(4),
      query: +b.query.toFixed(4),
      compute: +b.compute.toFixed(4),
      etl: +b.etl.toFixed(4),
      egress: +b.egress.toFixed(4),
      overhead: +b.overhead.toFixed(4),
      total: +b.total.toFixed(4),
    }));
    expect(breakdowns).toMatchSnapshot();
  });

  it.each(PROVIDERS)("generated SQL is stable · %s", (provider) => {
    const dialect = dialectForProvider(provider);
    const dims = columns.filter((c) => c.type === "string").slice(0, 2).map((c) => c.name);
    const measure = columns.find((c) => c.type === "float")?.name ?? columns[0].name;
    expect({
      bronze: buildBronzeDdl(dialect, {
        provider,
        bucket: `delta-${table}`,
        database: "delta_bronze",
        table,
        region: "us-east-1",
        columns,
      }),
      silver: buildSilverSql({
        dialect,
        source: { database: "delta_bronze", table },
        target: { database: "delta_silver", table },
        columns,
        dedupeKeys: [columns[0].name],
      }),
      gold: buildGoldSql({
        dialect,
        source: { database: "delta_silver", table },
        target: { database: "delta_gold", table: `${table}_agg` },
        dimensions: dims,
        measures: [{ column: measure, agg: "sum" }],
      }),
      quality: buildQualitySql({
        dialect,
        object: { database: "delta_silver", table },
        kind: "not_null",
        column: columns[0].name,
      }),
    }).toMatchSnapshot();
  });

  it.each(PROVIDERS)("IaC artifacts are stable · %s", (provider) => {
    const spec2 = {
      provider,
      bucket: `delta-${table}`,
      database: "delta_bronze",
      table,
      region: provider === "gcp" ? "us" : provider === "azure" ? "eastus" : "us-east-1",
      columns,
    };
    expect({
      terraform: buildTerraform(spec2),
      bicep: provider === "azure" ? buildBicep(spec2) : null,
      airflow: buildAirflowDag(spec2),
    }).toMatchSnapshot();
  });
});
