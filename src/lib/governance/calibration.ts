/**
 * Grades each workspace governance rule against what really happened on real
 * deployments, so a team can see whether a threshold is calibrated, too strict
 * (it would have blocked work that actually succeeded) or too loose (it let
 * through work that actually failed) — and what value the evidence suggests.
 *
 * Pure module: no I/O, fully unit-testable.
 */

export type RuleKey =
  | "max_null_pct"
  | "max_duplicate_pct"
  | "min_row_count"
  | "max_monthly_cost_usd"
  | "cost_tolerance_pct"
  | "require_preflight"
  | "block_on_fail";

export type GovernanceRuleValues = {
  max_null_pct: number;
  max_duplicate_pct: number;
  min_row_count: number;
  max_monthly_cost_usd: number;
  cost_tolerance_pct: number;
  require_preflight: boolean;
  block_on_fail: boolean;
};

/** One real deployment and the dataset facts behind it. */
export type DeploymentOutcome = {
  deploymentId: string;
  provider: string;
  /** succeeded | failed | running | pending */
  status: string;
  startedAt: string;
  projectName: string | null;
  datasetName: string | null;
  maxNullPct: number | null;
  duplicatePct: number | null;
  rowCount: number | null;
  /** Recorded spend attributed to this deployment's run. */
  costUsd: number;
  /** Whether a credential preflight ran before the load behind this deployment. */
  preflighted: boolean;
};

export type RuleVerdict = "calibrated" | "too_strict" | "too_loose" | "no_evidence";

export type RuleGrade = {
  key: RuleKey;
  label: string;
  current: number | boolean;
  verdict: RuleVerdict;
  grade: "A" | "B" | "C" | "D" | "F" | "—";
  score: number | null;
  /** Plain-language reading of the evidence. */
  summary: string;
  /** The observed numbers this verdict rests on. */
  evidence: string[];
  /** Value the real outcomes support, when one can be derived. */
  suggested?: number | boolean;
  sampleSize: number;
};

const VERDICT_SCORE: Record<RuleVerdict, number | null> = {
  calibrated: 100,
  too_loose: 45,
  too_strict: 60,
  no_evidence: null,
};

function letter(score: number | null): RuleGrade["grade"] {
  if (score === null) return "—";
  if (score >= 90) return "A";
  if (score >= 75) return "B";
  if (score >= 60) return "C";
  if (score >= 40) return "D";
  return "F";
}

function succeeded(o: DeploymentOutcome) {
  return o.status === "succeeded";
}
function failed(o: DeploymentOutcome) {
  return o.status === "failed";
}

function quantile(values: number[], q: number) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.round((sorted.length - 1) * q)));
  return sorted[idx] ?? 0;
}

function round(n: number, dp = 1) {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/** Shared shape for the three dataset-quality ceilings / floors. */
function gradeCeiling(args: {
  key: RuleKey;
  label: string;
  current: number;
  unit: string;
  /** Higher is worse (null %, duplicate %). */
  values: Array<{ value: number; ok: boolean }>;
}): RuleGrade {
  const known = args.values;
  if (known.length === 0) {
    return {
      key: args.key,
      label: args.label,
      current: args.current,
      verdict: "no_evidence",
      grade: "—",
      score: null,
      summary: "No deployed dataset has this measurement recorded yet.",
      evidence: [],
      sampleSize: 0,
    };
  }
  const okValues = known.filter((v) => v.ok).map((v) => v.value);
  const badValues = known.filter((v) => !v.ok).map((v) => v.value);
  const worstOk = okValues.length ? Math.max(...okValues) : null;
  const bestBad = badValues.length ? Math.min(...badValues) : null;
  const evidence: string[] = [];
  if (worstOk !== null) evidence.push(`Worst value among successful deployments: ${round(worstOk)}${args.unit}`);
  if (bestBad !== null) evidence.push(`Best value among failed deployments: ${round(bestBad)}${args.unit}`);
  evidence.push(`Current limit: ${round(args.current)}${args.unit}`);

  let verdict: RuleVerdict = "calibrated";
  let summary = `Every recorded outcome agrees with a limit of ${round(args.current)}${args.unit}.`;
  let suggested: number | undefined;

  if (worstOk !== null && worstOk > args.current) {
    verdict = "too_strict";
    const blocked = okValues.filter((v) => v > args.current).length;
    suggested = Math.ceil(worstOk);
    summary = `${blocked} deployment${blocked === 1 ? "" : "s"} succeeded above this limit, so it would have blocked work that worked. Real outcomes support ${suggested}${args.unit}.`;
  } else if (bestBad !== null && bestBad <= args.current) {
    verdict = "too_loose";
    const slipped = badValues.filter((v) => v <= args.current).length;
    suggested = Math.max(0, Math.floor(bestBad) - 1);
    summary = `${slipped} deployment${slipped === 1 ? " that" : "s that"} failed sat inside this limit, so it let trouble through. Real outcomes support ${suggested}${args.unit}.`;
  } else if (worstOk !== null && args.current > worstOk * 2 && worstOk > 0) {
    verdict = "too_loose";
    suggested = Math.ceil(worstOk * 1.25);
    summary = `The limit is more than twice the worst value ever deployed (${round(worstOk)}${args.unit}), so it barely constrains anything. ${suggested}${args.unit} would still pass every success.`;
  }

  const score = VERDICT_SCORE[verdict];
  return {
    key: args.key,
    label: args.label,
    current: args.current,
    verdict,
    grade: letter(score),
    score,
    summary,
    evidence,
    ...(suggested !== undefined ? { suggested } : {}),
    sampleSize: known.length,
  };
}

export function gradeRulesAgainstOutcomes(rules: GovernanceRuleValues, outcomes: DeploymentOutcome[]): {
  grades: RuleGrade[];
  overallScore: number | null;
  overallGrade: RuleGrade["grade"];
  totals: { deployments: number; succeeded: number; failed: number; graded: number; spend: number };
} {
  const decided = outcomes.filter((o) => succeeded(o) || failed(o));

  const nulls = decided
    .filter((o) => o.maxNullPct !== null)
    .map((o) => ({ value: o.maxNullPct as number, ok: succeeded(o) }));
  const dupes = decided
    .filter((o) => o.duplicatePct !== null)
    .map((o) => ({ value: o.duplicatePct as number, ok: succeeded(o) }));

  const grades: RuleGrade[] = [
    gradeCeiling({ key: "max_null_pct", label: "Maximum null rate", current: Number(rules.max_null_pct), unit: "%", values: nulls }),
    gradeCeiling({ key: "max_duplicate_pct", label: "Maximum duplicate rate", current: Number(rules.max_duplicate_pct), unit: "%", values: dupes }),
  ];

  /* ---------------------------------------------------- minimum row count ---- */
  const rowCounts = decided.filter((o) => o.rowCount !== null);
  if (rowCounts.length === 0) {
    grades.push({
      key: "min_row_count",
      label: "Minimum row count",
      current: Number(rules.min_row_count),
      verdict: "no_evidence",
      grade: "—",
      score: null,
      summary: "No deployed dataset has a row count recorded yet.",
      evidence: [],
      sampleSize: 0,
    });
  } else {
    const okRows = rowCounts.filter((o) => succeeded(o)).map((o) => o.rowCount as number);
    const smallestSuccess = okRows.length ? Math.min(...okRows) : null;
    let verdict: RuleVerdict = "calibrated";
    let suggested: number | undefined;
    let summary = `Every successful deployment cleared the floor of ${rules.min_row_count} rows.`;
    if (smallestSuccess !== null && smallestSuccess < Number(rules.min_row_count)) {
      verdict = "too_strict";
      suggested = Math.max(0, Math.floor(smallestSuccess * 0.9));
      summary = `A dataset of ${smallestSuccess} rows deployed successfully, below this floor. Real outcomes support ${suggested} rows.`;
    } else if (smallestSuccess !== null && smallestSuccess > Number(rules.min_row_count) * 10 && Number(rules.min_row_count) > 0) {
      verdict = "too_loose";
      suggested = Math.floor(smallestSuccess * 0.5);
      summary = `The smallest dataset ever deployed had ${smallestSuccess} rows — far above this floor, so it never bites. ${suggested} rows would still pass everything.`;
    }
    const score = VERDICT_SCORE[verdict];
    grades.push({
      key: "min_row_count",
      label: "Minimum row count",
      current: Number(rules.min_row_count),
      verdict,
      grade: letter(score),
      score,
      summary,
      evidence: [
        smallestSuccess !== null ? `Smallest successful deployment: ${smallestSuccess} rows` : "No successful deployment has a row count",
        `Current floor: ${rules.min_row_count} rows`,
      ],
      ...(suggested !== undefined ? { suggested } : {}),
      sampleSize: rowCounts.length,
    });
  }

  /* ------------------------------------------------------------- cost rules -- */
  const spends = outcomes.map((o) => o.costUsd).filter((n) => n > 0);
  const totalSpend = outcomes.reduce((s, o) => s + o.costUsd, 0);
  const ceiling = Number(rules.max_monthly_cost_usd);
  if (spends.length === 0) {
    grades.push(
      {
        key: "max_monthly_cost_usd",
        label: "Monthly cost ceiling",
        current: ceiling,
        verdict: "no_evidence",
        grade: "—",
        score: null,
        summary: "No spend has been recorded against a deployment yet.",
        evidence: [],
        sampleSize: 0,
      },
      {
        key: "cost_tolerance_pct",
        label: "Cost overrun tolerance",
        current: Number(rules.cost_tolerance_pct),
        verdict: "no_evidence",
        grade: "—",
        score: null,
        summary: "Cost variance needs at least a couple of priced deployments.",
        evidence: [],
        sampleSize: 0,
      },
    );
  } else {
    const p95 = quantile(spends, 0.95);
    const median = quantile(spends, 0.5);
    let verdict: RuleVerdict = "calibrated";
    let suggested: number | undefined;
    let summary = `Recorded spend of $${round(totalSpend, 2)} sits inside the $${round(ceiling, 2)} ceiling.`;
    if (totalSpend > ceiling) {
      verdict = "too_strict";
      suggested = Math.ceil(totalSpend * 1.2);
      summary = `Real spend is already $${round(totalSpend, 2)}, over the ceiling. Actual usage supports $${suggested}.`;
    } else if (ceiling > totalSpend * 5 && totalSpend > 0) {
      verdict = "too_loose";
      suggested = Math.ceil(totalSpend * 2);
      summary = `The ceiling is more than five times real spend ($${round(totalSpend, 2)}), so it would not catch an overrun. $${suggested} tracks reality.`;
    }
    const score = VERDICT_SCORE[verdict];
    grades.push({
      key: "max_monthly_cost_usd",
      label: "Monthly cost ceiling",
      current: ceiling,
      verdict,
      grade: letter(score),
      score,
      summary,
      evidence: [
        `Recorded spend across deployments: $${round(totalSpend, 2)}`,
        `Most expensive deployment: $${round(Math.max(...spends), 2)}`,
        `Current ceiling: $${round(ceiling, 2)}`,
      ],
      ...(suggested !== undefined ? { suggested } : {}),
      sampleSize: spends.length,
    });

    const observedVariance = median > 0 ? ((p95 - median) / median) * 100 : 0;
    const current = Number(rules.cost_tolerance_pct);
    let tVerdict: RuleVerdict = "calibrated";
    let tSuggested: number | undefined;
    let tSummary = `Real deployment costs vary by about ${round(observedVariance)}%, which your ${round(current)}% tolerance covers.`;
    if (observedVariance > current) {
      tVerdict = "too_strict";
      tSuggested = Math.ceil(observedVariance);
      tSummary = `Deployment costs already vary by ${round(observedVariance)}%, more than the ${round(current)}% tolerance, so normal variation would raise alerts. ${tSuggested}% matches reality.`;
    } else if (current > Math.max(observedVariance, 1) * 4) {
      tVerdict = "too_loose";
      tSuggested = Math.max(5, Math.ceil(Math.max(observedVariance, 1) * 2));
      tSummary = `Costs only vary by ${round(observedVariance)}%, so a ${round(current)}% tolerance would hide a real overrun. ${tSuggested}% still absorbs normal variation.`;
    }
    const tScore = VERDICT_SCORE[tVerdict];
    grades.push({
      key: "cost_tolerance_pct",
      label: "Cost overrun tolerance",
      current,
      verdict: tVerdict,
      grade: letter(tScore),
      score: tScore,
      summary: tSummary,
      evidence: [
        `Median deployment cost: $${round(median, 2)}`,
        `95th percentile cost: $${round(p95, 2)}`,
        `Observed variation: ${round(observedVariance)}%`,
      ],
      ...(tSuggested !== undefined ? { suggested: tSuggested } : {}),
      sampleSize: spends.length,
    });
  }

  /* ---------------------------------------------------------- preflight ------ */
  const withPre = decided.filter((o) => o.preflighted);
  const withoutPre = decided.filter((o) => !o.preflighted);
  const rate = (list: DeploymentOutcome[]) => (list.length ? (list.filter(succeeded).length / list.length) * 100 : null);
  const preRate = rate(withPre);
  const noPreRate = rate(withoutPre);
  if (decided.length === 0) {
    grades.push({
      key: "require_preflight",
      label: "Require a credential preflight",
      current: rules.require_preflight,
      verdict: "no_evidence",
      grade: "—",
      score: null,
      summary: "No finished deployment yet, so the preflight rule cannot be judged.",
      evidence: [],
      sampleSize: 0,
    });
  } else {
    let verdict: RuleVerdict = "calibrated";
    let suggested: boolean | undefined;
    let summary = rules.require_preflight
      ? "Preflight is required, and checked deployments are the ones that succeed."
      : "Preflight is optional and outcomes do not show it making a difference.";
    if (!rules.require_preflight && noPreRate !== null && preRate !== null && noPreRate < preRate - 10) {
      verdict = "too_loose";
      suggested = true;
      summary = `Deployments without a preflight succeed ${round(noPreRate)}% of the time versus ${round(preRate)}% with one — worth requiring it.`;
    } else if (rules.require_preflight && noPreRate !== null && preRate !== null && noPreRate >= preRate) {
      verdict = "too_strict";
      suggested = false;
      summary = `Unchecked deployments succeed just as often (${round(noPreRate)}% versus ${round(preRate)}%), so the requirement is not earning its cost.`;
    }
    const score = VERDICT_SCORE[verdict];
    grades.push({
      key: "require_preflight",
      label: "Require a credential preflight",
      current: rules.require_preflight,
      verdict,
      grade: letter(score),
      score,
      summary,
      evidence: [
        preRate !== null ? `With preflight: ${round(preRate)}% succeeded (${withPre.length} deployments)` : "No preflighted deployments yet",
        noPreRate !== null ? `Without preflight: ${round(noPreRate)}% succeeded (${withoutPre.length} deployments)` : "No unchecked deployments yet",
      ],
      ...(suggested !== undefined ? { suggested } : {}),
      sampleSize: decided.length,
    });
  }

  /* --------------------------------------------------------- block on fail --- */
  const failedButClean = decided.filter(
    (o) =>
      failed(o) &&
      (o.maxNullPct ?? 0) <= Number(rules.max_null_pct) &&
      (o.duplicatePct ?? 0) <= Number(rules.max_duplicate_pct),
  ).length;
  const succeededButDirty = decided.filter(
    (o) =>
      succeeded(o) &&
      ((o.maxNullPct ?? 0) > Number(rules.max_null_pct) || (o.duplicatePct ?? 0) > Number(rules.max_duplicate_pct)),
  ).length;
  if (decided.length === 0) {
    grades.push({
      key: "block_on_fail",
      label: "Block deployments that break the rules",
      current: rules.block_on_fail,
      verdict: "no_evidence",
      grade: "—",
      score: null,
      summary: "No finished deployment yet, so blocking cannot be judged.",
      evidence: [],
      sampleSize: 0,
    });
  } else {
    let verdict: RuleVerdict = "calibrated";
    let suggested: boolean | undefined;
    let summary = rules.block_on_fail
      ? "Blocking is on and no clean deployment was stopped needlessly."
      : "Blocking is off and no rule-breaking dataset has caused a failure.";
    if (rules.block_on_fail && succeededButDirty === 0 && failedButClean > 0) {
      verdict = "too_strict";
      suggested = false;
      summary = `${failedButClean} deployment${failedButClean === 1 ? "" : "s"} failed for reasons the quality rules never see, while no rule-breaking dataset failed — blocking is stopping the wrong things.`;
    } else if (!rules.block_on_fail && succeededButDirty > 0) {
      verdict = "too_loose";
      suggested = true;
      summary = `${succeededButDirty} deployment${succeededButDirty === 1 ? "" : "s"} went out breaking your quality rules. Turning blocking on would have caught them.`;
    }
    const score = VERDICT_SCORE[verdict];
    grades.push({
      key: "block_on_fail",
      label: "Block deployments that break the rules",
      current: rules.block_on_fail,
      verdict,
      grade: letter(score),
      score,
      summary,
      evidence: [
        `Deployed while breaking the quality rules: ${succeededButDirty}`,
        `Failed while inside the quality rules: ${failedButClean}`,
      ],
      ...(suggested !== undefined ? { suggested } : {}),
      sampleSize: decided.length,
    });
  }

  const scored = grades.filter((g) => g.score !== null);
  const overallScore = scored.length
    ? Math.round(scored.reduce((s, g) => s + (g.score as number), 0) / scored.length)
    : null;

  return {
    grades,
    overallScore,
    overallGrade: letter(overallScore),
    totals: {
      deployments: outcomes.length,
      succeeded: outcomes.filter(succeeded).length,
      failed: outcomes.filter(failed).length,
      graded: scored.length,
      spend: round(totalSpend, 2),
    },
  };
}
