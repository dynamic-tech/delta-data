/**
 * Grades a synthetic stress fixture against a workspace's own governance rules
 * (null ceiling, duplicate ceiling, minimum rows, monthly cost ceiling and
 * tolerance). Pure — shared by the Stress Lab UI, the fixture explorer and the
 * Vitest suites.
 */
import type { StressResult } from "./harness";

export type GovernanceRuleValues = {
  max_null_pct: number;
  max_duplicate_pct: number;
  min_row_count: number;
  max_monthly_cost_usd: number;
  cost_tolerance_pct: number;
};

export type RuleCheck = {
  id: string;
  label: string;
  actual: number;
  limit: number;
  unit: "pct" | "rows" | "usd";
  passed: boolean;
  /** 0 = fully failing, 1 = comfortably inside the rule */
  headroom: number;
  weight: number;
  explanation: string;
};

export type FixtureGrade = {
  fixture: string;
  score: number;
  grade: "A" | "B" | "C" | "D" | "F";
  passed: boolean;
  checks: RuleCheck[];
  failed: RuleCheck[];
};

const clamp01 = (n: number) => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

/** Headroom for a "must stay at or below" rule. */
function underHeadroom(actual: number, limit: number) {
  if (limit <= 0) return actual <= 0 ? 1 : 0;
  return clamp01(1 - actual / limit);
}

/** Headroom for a "must reach at least" rule. */
function overHeadroom(actual: number, limit: number) {
  if (limit <= 0) return 1;
  return clamp01(actual / limit);
}

function fmt(value: number, unit: RuleCheck["unit"]) {
  if (unit === "pct") return `${value.toFixed(1)}%`;
  if (unit === "usd") return `$${value.toFixed(2)}`;
  return value.toLocaleString();
}

export function gradeFixture(result: StressResult, rules: GovernanceRuleValues): FixtureGrade {
  const cheapest = Math.min(...result.costs.map((c) => c.total));
  const ceiling = Number(rules.max_monthly_cost_usd) || 0;
  const tolerance = ceiling * (1 + (Number(rules.cost_tolerance_pct) || 0) / 100);

  const checks: RuleCheck[] = [
    {
      id: "null_rate",
      label: "Highest column null rate",
      actual: result.quality.maxNullPct,
      limit: Number(rules.max_null_pct),
      unit: "pct",
      passed: result.quality.maxNullPct <= Number(rules.max_null_pct),
      headroom: underHeadroom(result.quality.maxNullPct, Number(rules.max_null_pct)),
      weight: 3,
      explanation: `Worst column is ${fmt(result.quality.maxNullPct, "pct")} empty; the workspace allows up to ${fmt(Number(rules.max_null_pct), "pct")}.`,
    },
    {
      id: "duplicates",
      label: "Duplicate rows",
      actual: result.quality.duplicatePct,
      limit: Number(rules.max_duplicate_pct),
      unit: "pct",
      passed: result.quality.duplicatePct <= Number(rules.max_duplicate_pct),
      headroom: underHeadroom(result.quality.duplicatePct, Number(rules.max_duplicate_pct)),
      weight: 3,
      explanation: `${fmt(result.quality.duplicatePct, "pct")} of rows repeat; the workspace allows up to ${fmt(Number(rules.max_duplicate_pct), "pct")}.`,
    },
    {
      id: "row_count",
      label: "Row volume",
      actual: result.metrics.rows,
      limit: Number(rules.min_row_count),
      unit: "rows",
      passed: result.metrics.rows >= Number(rules.min_row_count),
      headroom: overHeadroom(result.metrics.rows, Number(rules.min_row_count)),
      weight: 1,
      explanation: `${fmt(result.metrics.rows, "rows")} rows against a minimum of ${fmt(Number(rules.min_row_count), "rows")}.`,
    },
    {
      id: "cost_ceiling",
      label: "Cheapest monthly estimate vs ceiling",
      actual: cheapest,
      limit: ceiling,
      unit: "usd",
      passed: cheapest <= ceiling,
      headroom: underHeadroom(cheapest, ceiling),
      weight: 2,
      explanation: `Cheapest provider costs ${fmt(cheapest, "usd")} a month against a ceiling of ${fmt(ceiling, "usd")}.`,
    },
    {
      id: "cost_tolerance",
      label: "Cheapest monthly estimate vs tolerance",
      actual: cheapest,
      limit: tolerance,
      unit: "usd",
      passed: cheapest <= tolerance,
      headroom: underHeadroom(cheapest, tolerance),
      weight: 1,
      explanation: `Tolerance allows ${fmt(tolerance, "usd")} (${Number(rules.cost_tolerance_pct)}% over the ceiling); this fixture needs ${fmt(cheapest, "usd")}.`,
    },
  ];

  const totalWeight = checks.reduce((s, c) => s + c.weight, 0);
  // A failing rule scores nothing; a passing rule scores by how much headroom is left.
  const earned = checks.reduce((s, c) => s + c.weight * (c.passed ? 0.7 + 0.3 * c.headroom : 0), 0);
  const score = Math.round((earned / totalWeight) * 100);
  const grade = score >= 90 ? "A" : score >= 75 ? "B" : score >= 60 ? "C" : score >= 40 ? "D" : "F";

  return {
    fixture: result.fixture,
    score,
    grade,
    passed: checks.every((c) => c.passed),
    checks,
    failed: checks.filter((c) => !c.passed),
  };
}

export function gradeFixtures(results: StressResult[], rules: GovernanceRuleValues): FixtureGrade[] {
  return results.map((r) => gradeFixture(r, rules));
}

export function scoreTone(score: number) {
  if (score >= 75) return "pass" as const;
  if (score >= 40) return "warn" as const;
  return "fail" as const;
}
