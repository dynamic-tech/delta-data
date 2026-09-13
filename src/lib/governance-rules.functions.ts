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
