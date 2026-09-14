import { describe, expect, it } from "vitest";
import { gradeRulesAgainstOutcomes, type DeploymentOutcome, type GovernanceRuleValues } from "@/lib/governance/calibration";

const rules: GovernanceRuleValues = {
  max_null_pct: 30,
  max_duplicate_pct: 5,
  min_row_count: 100,
  max_monthly_cost_usd: 500,
  cost_tolerance_pct: 20,
  require_preflight: true,
  block_on_fail: false,
};

function outcome(o: Partial<DeploymentOutcome> & { deploymentId: string; status: string }): DeploymentOutcome {
  return {
    provider: "aws",
    startedAt: "2026-01-01T00:00:00Z",
    projectName: "delta-orders",
    datasetName: "orders.csv",
    maxNullPct: 5,
    duplicatePct: 1,
    rowCount: 1000,
    costUsd: 100,
    preflighted: true,
    ...o,
  };
}

describe("gradeRulesAgainstOutcomes", () => {
  it("reports no evidence when nothing has been deployed", () => {
    const res = gradeRulesAgainstOutcomes(rules, []);
    expect(res.grades).toHaveLength(7);
    expect(res.grades.every((g) => g.verdict === "no_evidence")).toBe(true);
    expect(res.overallScore).toBeNull();
    expect(res.overallGrade).toBe("—");
  });

  it("flags a null-rate ceiling as too strict when higher rates deployed fine", () => {
    const res = gradeRulesAgainstOutcomes(rules, [
      outcome({ deploymentId: "a", status: "succeeded", maxNullPct: 42 }),
      outcome({ deploymentId: "b", status: "succeeded", maxNullPct: 38 }),
    ]);
    const nullRule = res.grades.find((g) => g.key === "max_null_pct")!;
    expect(nullRule.verdict).toBe("too_strict");
    expect(nullRule.suggested).toBe(42);
    expect(nullRule.sampleSize).toBe(2);
  });

  it("flags a duplicate ceiling as too loose when failures sat inside it", () => {
    const res = gradeRulesAgainstOutcomes(rules, [
      outcome({ deploymentId: "a", status: "succeeded", duplicatePct: 1 }),
      outcome({ deploymentId: "b", status: "failed", duplicatePct: 4 }),
    ]);
    const dup = res.grades.find((g) => g.key === "max_duplicate_pct")!;
    expect(dup.verdict).toBe("too_loose");
    expect(dup.suggested).toBe(3);
  });

  it("raises the cost ceiling when real spend already exceeds it", () => {
    const res = gradeRulesAgainstOutcomes(rules, [
      outcome({ deploymentId: "a", status: "succeeded", costUsd: 400 }),
      outcome({ deploymentId: "b", status: "succeeded", costUsd: 400 }),
    ]);
    const cost = res.grades.find((g) => g.key === "max_monthly_cost_usd")!;
    expect(cost.verdict).toBe("too_strict");
    expect(cost.suggested).toBe(960);
  });

  it("recommends turning blocking on when dirty datasets still deployed", () => {
    const res = gradeRulesAgainstOutcomes(rules, [
      outcome({ deploymentId: "a", status: "succeeded", maxNullPct: 80 }),
    ]);
    const block = res.grades.find((g) => g.key === "block_on_fail")!;
    expect(block.verdict).toBe("too_loose");
    expect(block.suggested).toBe(true);
  });

  it("scores calibrated rules highest and counts totals", () => {
    const res = gradeRulesAgainstOutcomes(rules, [
      outcome({ deploymentId: "a", status: "succeeded", maxNullPct: 25, duplicatePct: 4, rowCount: 120, costUsd: 200 }),
      outcome({ deploymentId: "b", status: "failed", maxNullPct: 45, duplicatePct: 9, rowCount: 150, costUsd: 250 }),
    ]);
    expect(res.totals).toMatchObject({ deployments: 2, succeeded: 1, failed: 1 });
    expect(res.overallScore).not.toBeNull();
    const nullRule = res.grades.find((g) => g.key === "max_null_pct")!;
    expect(nullRule.verdict).toBe("calibrated");
    expect(nullRule.grade).toBe("A");
  });
});
