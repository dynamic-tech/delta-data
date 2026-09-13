import { describe, it, expect } from "vitest";
import { SYNTHETIC_DATASETS } from "./fixtures/datasets";
import { runStressFixture } from "@/lib/stress/harness";
import { gradeFixture, gradeFixtures, type GovernanceRuleValues } from "@/lib/stress/governance";

const RULES: GovernanceRuleValues = {
  max_null_pct: 30,
  max_duplicate_pct: 5,
  min_row_count: 100,
  max_monthly_cost_usd: 500,
  cost_tolerance_pct: 20,
};

describe("fixture governance grading", () => {
  const results = SYNTHETIC_DATASETS.map((s) => runStressFixture(s));

  it("grades every fixture with a score in range and a matching letter", () => {
    for (const g of gradeFixtures(results, RULES)) {
      expect(g.score).toBeGreaterThanOrEqual(0);
      expect(g.score).toBeLessThanOrEqual(100);
      expect(g.checks).toHaveLength(5);
      expect(g.passed).toBe(g.failed.length === 0);
      if (g.passed) expect(g.score).toBeGreaterThan(40);
    }
  });

  it("fails the null rule on the 95%-null telemetry fixture", () => {
    const heavy = results.find((r) => r.quality.maxNullPct > 90);
    expect(heavy).toBeTruthy();
    const g = gradeFixture(heavy!, RULES);
    expect(g.passed).toBe(false);
    expect(g.failed.map((f) => f.id)).toContain("null_rate");
  });

  it("scores lower when the rules get stricter", () => {
    const first = results[0]!;
    const lenient = gradeFixture(first, RULES).score;
    const strict = gradeFixture(first, { ...RULES, max_null_pct: 0.01, max_duplicate_pct: 0.01, min_row_count: 1e9 }).score;
    expect(strict).toBeLessThan(lenient);
  });
});
