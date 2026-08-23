/**
 * Threshold suite: every stress fixture is graded against its explicit
 * pass/fail bounds (profiling quality, cost band, cross-cloud spread, runtime
 * and throughput). Uses the same harness the Stress Lab dashboard runs.
 */
import { describe, expect, it, afterAll } from "vitest";
import { SYNTHETIC_DATASETS, type SyntheticSpec } from "./fixtures/datasets";
import { runStressFixture, type StressResult } from "@/lib/stress/harness";

const results: StressResult[] = [];

describe.each(SYNTHETIC_DATASETS)("stress thresholds: $name", (spec: SyntheticSpec) => {
  const result = runStressFixture(spec);
  results.push(result);

  it.each(result.checks.map((c) => [c.id, c] as const))("%s stays within its threshold", (_id, c) => {
    expect(`${c.label}: ${c.actual} (bound ${c.bound})`).toBe(
      c.passed ? `${c.label}: ${c.actual} (bound ${c.bound})` : "WITHIN THRESHOLD",
    );
  });

  it("records runtime and resource metrics", () => {
    expect(result.metrics.totalMs).toBeGreaterThan(0);
    expect(result.metrics.timings.length).toBeGreaterThanOrEqual(5);
    expect(result.metrics.cells).toBeGreaterThan(0);
    expect(result.metrics.generatedSqlChars).toBeGreaterThan(100);
    expect(result.metrics.generatedArtifactChars).toBeGreaterThan(100);
  });

  it("reports a cost delta for every cloud", () => {
    expect(result.costs).toHaveLength(3);
    expect(Math.min(...result.costs.map((c) => c.deltaVsCheapestUsd))).toBe(0);
  });
});

afterAll(() => {
  const width = Math.max(...results.map((r) => r.fixture.length), 8);
  const lines = results.map((r) => {
    const failed = r.checks.filter((c) => !c.passed).map((c) => c.id);
    return `${r.passed ? "PASS" : "FAIL"}  ${r.fixture.padEnd(width)}  ${r.metrics.totalMs.toFixed(1)}ms  ${r.metrics.cellsPerSecond.toLocaleString()} cells/s  cheapest=${r.cheapest} spread=${r.spreadPct}%  ${failed.length ? "failed: " + failed.join(",") : ""}`;
  });
  // eslint-disable-next-line no-console
  console.log(["", "=== Delta stress threshold report ===", ...lines, ""].join("\n"));
});
