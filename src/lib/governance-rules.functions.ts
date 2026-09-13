import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

export const DEFAULT_RULES = {
  max_null_pct: 30,
  max_duplicate_pct: 5,
  min_row_count: 100,
  max_monthly_cost_usd: 500,
  cost_tolerance_pct: 20,
  require_preflight: true,
  block_on_fail: false,
  notes: "",
};

/** Reads the active workspace's governance rules (defaults when none saved yet). */
export const getGovernanceRules = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data, error } = await context.supabase
      .from("workspace_governance_rules")
      .select("*")
      .eq("workspace_id", ws.id)
      .maybeSingle();
    if (error) throw new Error(error.message);
    return {
      workspaceId: ws.id,
      workspaceName: ws.name ?? "",
      role: ws.role,
      canEdit: ws.role === "owner" || ws.role === "admin",
      rules: data ? { ...DEFAULT_RULES, ...data, notes: data.notes ?? "" } : { ...DEFAULT_RULES },
      saved: !!data,
    };
  });

export const saveGovernanceRules = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        maxNullPct: z.number().min(0).max(100),
        maxDuplicatePct: z.number().min(0).max(100),
        minRowCount: z.number().int().min(0),
        maxMonthlyCostUsd: z.number().min(0),
        costTolerancePct: z.number().min(0).max(1000),
        requirePreflight: z.boolean(),
        blockOnFail: z.boolean(),
        notes: z.string().max(4000).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceAdmin } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceAdmin(context.supabase, context.userId);
    const { data: row, error } = await context.supabase
      .from("workspace_governance_rules")
      .upsert(
        {
          workspace_id: ws.id,
          max_null_pct: data.maxNullPct,
          max_duplicate_pct: data.maxDuplicatePct,
          min_row_count: data.minRowCount,
          max_monthly_cost_usd: data.maxMonthlyCostUsd,
          cost_tolerance_pct: data.costTolerancePct,
          require_preflight: data.requirePreflight,
          block_on_fail: data.blockOnFail,
          notes: data.notes ?? null,
          updated_by: context.userId,
        },
        { onConflict: "workspace_id" },
      )
      .select("*")
      .single();
    if (error) throw new Error(error.message);
    return row;
  });

/** Evaluates the workspace's own rules against every profiled dataset + tracked spend. */
export const evaluateGovernanceRules = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data: saved } = await context.supabase
      .from("workspace_governance_rules")
      .select("*")
      .eq("workspace_id", ws.id)
      .maybeSingle();
    const rules = { ...DEFAULT_RULES, ...(saved ?? {}) };

    const { data: datasets } = await context.supabase
      .from("datasets")
      .select("id, name, row_count")
      .order("created_at", { ascending: false })
      .limit(50);
    const ids = (datasets ?? []).map((d) => d.id);
    const { data: profiles } = ids.length
      ? await context.supabase
          .from("dataset_profiles")
          .select("dataset_id, column_stats, quality_issues, created_at")
          .in("dataset_id", ids)
          .order("created_at", { ascending: false })
      : { data: [] as Array<{ dataset_id: string; column_stats: unknown; quality_issues: unknown }> };

    const latest = new Map<string, { column_stats: unknown; quality_issues: unknown }>();
    for (const p of profiles ?? []) if (!latest.has(p.dataset_id)) latest.set(p.dataset_id, p);

    const findings = (datasets ?? []).map((d) => {
      const p = latest.get(d.id);
      const stats = Array.isArray(p?.column_stats)
        ? (p!.column_stats as Array<{ name: string; nullPct: number }>)
        : [];
      const issues = Array.isArray(p?.quality_issues)
        ? (p!.quality_issues as Array<{ kind: string; value?: number | string }>)
        : [];
      const maxNull = stats.reduce((m, s) => Math.max(m, Number(s.nullPct) || 0), 0);
      const dupIssue = issues.find((i) => i.kind === "duplicate_rows");
      const dupPct = dupIssue && typeof dupIssue.value === "number" ? dupIssue.value : 0;
      const violations: string[] = [];
      if (!p) violations.push("No saved profile — quality cannot be verified");
      if (maxNull > Number(rules.max_null_pct))
        violations.push(`Highest null rate ${maxNull.toFixed(1)}% exceeds ${rules.max_null_pct}%`);
      if (dupPct > Number(rules.max_duplicate_pct))
        violations.push(`Duplicate rows ${dupPct.toFixed(1)}% exceed ${rules.max_duplicate_pct}%`);
      if ((d.row_count ?? 0) < Number(rules.min_row_count))
        violations.push(`${d.row_count ?? 0} rows is below the minimum of ${rules.min_row_count}`);
      return {
        datasetId: d.id,
        name: d.name,
        rowCount: d.row_count ?? 0,
        maxNullPct: maxNull,
        duplicatePct: dupPct,
        issueCount: issues.length,
        violations,
        passed: violations.length === 0,
      };
    });

    const { data: costs } = await context.supabase.from("cost_records").select("amount_usd").limit(1000);
    const totalSpend = (costs ?? []).reduce((s, c) => s + Number(c.amount_usd ?? 0), 0);
    const ceiling = Number(rules.max_monthly_cost_usd);
    const tolerance = ceiling * (1 + Number(rules.cost_tolerance_pct) / 100);

    return {
      rules,
      findings,
      cost: {
        totalSpend,
        ceiling,
        tolerance,
        withinCeiling: totalSpend <= ceiling,
        withinTolerance: totalSpend <= tolerance,
      },
      passed: findings.every((f) => f.passed) && totalSpend <= tolerance,
    };
  });

/**
 * Grades every governance rule against real deployment outcomes: what actually
 * succeeded or failed in the clouds, the dataset quality behind each one, and
 * the spend it drew. Lets a team tune thresholds to reality instead of guesses.
 */
export const gradeGovernanceOutcomes = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const { gradeRulesAgainstOutcomes } = await import("@/lib/governance/calibration");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const sb = context.supabase;

    const { data: saved } = await sb
      .from("workspace_governance_rules")
      .select("*")
      .eq("workspace_id", ws.id)
      .maybeSingle();
    const rules = { ...DEFAULT_RULES, ...(saved ?? {}) };

    const { data: deployments } = await sb
      .from("cloud_deployments")
      .select("id, provider, status, started_at, project_name, load_run_id, pipeline_id")
      .order("started_at", { ascending: false })
      .limit(100);
    const deps = deployments ?? [];

    const runIds = deps.map((d) => d.load_run_id).filter((v): v is string => !!v);
    const { data: runs } = runIds.length
      ? await sb.from("load_runs").select("id, dataset_id").in("id", runIds)
      : { data: [] as Array<{ id: string; dataset_id: string | null }> };
    const runDataset = new Map((runs ?? []).map((r) => [r.id, r.dataset_id]));

    const datasetIds = [...new Set((runs ?? []).map((r) => r.dataset_id).filter((v): v is string => !!v))];
    const { data: datasets } = datasetIds.length
      ? await sb.from("datasets").select("id, name, row_count").in("id", datasetIds)
      : { data: [] as Array<{ id: string; name: string; row_count: number | null }> };
    const datasetById = new Map((datasets ?? []).map((d) => [d.id, d]));

    const { data: profiles } = datasetIds.length
      ? await sb
          .from("dataset_profiles")
          .select("dataset_id, column_stats, quality_issues, created_at")
          .in("dataset_id", datasetIds)
          .order("created_at", { ascending: false })
      : { data: [] as Array<{ dataset_id: string; column_stats: unknown; quality_issues: unknown }> };
    const latestProfile = new Map<string, { column_stats: unknown; quality_issues: unknown }>();
    for (const p of profiles ?? []) if (!latestProfile.has(p.dataset_id)) latestProfile.set(p.dataset_id, p);

    const { data: costs } = runIds.length
      ? await sb.from("cost_records").select("load_run_id, amount_usd").in("load_run_id", runIds)
      : { data: [] as Array<{ load_run_id: string | null; amount_usd: number }> };
    const spendByRun = new Map<string, number>();
    for (const c of costs ?? []) {
      if (!c.load_run_id) continue;
      spendByRun.set(c.load_run_id, (spendByRun.get(c.load_run_id) ?? 0) + Number(c.amount_usd ?? 0));
    }

    const { data: preEvents } = runIds.length
      ? await sb.from("load_run_events").select("run_id, step").in("run_id", runIds).like("step", "preflight:%")
      : { data: [] as Array<{ run_id: string; step: string }> };
    const preflighted = new Set((preEvents ?? []).map((e) => e.run_id));

    const outcomes = deps.map((d) => {
      const datasetId = d.load_run_id ? runDataset.get(d.load_run_id) ?? null : null;
      const ds = datasetId ? datasetById.get(datasetId) : undefined;
      const profile = datasetId ? latestProfile.get(datasetId) : undefined;
      const stats = Array.isArray(profile?.column_stats)
        ? (profile!.column_stats as Array<{ nullPct?: number }>)
        : [];
      const issues = Array.isArray(profile?.quality_issues)
        ? (profile!.quality_issues as Array<{ kind: string; value?: number | string }>)
        : [];
      const dup = issues.find((i) => i.kind === "duplicate_rows");
      return {
        deploymentId: d.id,
        provider: d.provider,
        status: d.status,
        startedAt: d.started_at,
        projectName: d.project_name ?? null,
        datasetName: ds?.name ?? null,
        maxNullPct: stats.length ? stats.reduce((m, s) => Math.max(m, Number(s.nullPct) || 0), 0) : null,
        duplicatePct: profile ? (typeof dup?.value === "number" ? dup.value : 0) : null,
        rowCount: ds?.row_count ?? null,
        costUsd: d.load_run_id ? spendByRun.get(d.load_run_id) ?? 0 : 0,
        preflighted: d.load_run_id ? preflighted.has(d.load_run_id) : false,
      };
    });

    const graded = gradeRulesAgainstOutcomes(
      {
        max_null_pct: Number(rules.max_null_pct),
        max_duplicate_pct: Number(rules.max_duplicate_pct),
        min_row_count: Number(rules.min_row_count),
        max_monthly_cost_usd: Number(rules.max_monthly_cost_usd),
        cost_tolerance_pct: Number(rules.cost_tolerance_pct),
        require_preflight: !!rules.require_preflight,
        block_on_fail: !!rules.block_on_fail,
      },
      outcomes,
    );

    return { workspaceId: ws.id, canEdit: ws.role === "owner" || ws.role === "admin", ...graded, outcomes };
  });
