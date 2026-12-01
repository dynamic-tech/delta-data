import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import {
  getGovernanceRules,
  saveGovernanceRules,
  evaluateGovernanceRules,
  gradeGovernanceOutcomes,
} from "@/lib/governance-rules.functions";
import type { RuleGrade, RuleKey } from "@/lib/governance/calibration";
import { formatUsd } from "@/lib/governance";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { CheckCircle2, XCircle } from "lucide-react";
import { SectionHelp } from "@/components/HelpText";

export const Route = createFileRoute("/_authenticated/governance-rules")({
  head: () => ({
    meta: [
      { title: "Workspace governance rules · Delta" },
      {
        name: "description",
        content: "Set your team's own data quality thresholds and cost tolerances that every deployment must satisfy.",
      },
      { property: "og:title", content: "Workspace governance rules · Delta" },
      { property: "og:description", content: "Per-team quality thresholds and cost tolerances for deployments." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: GovernanceRulesPage,
});

const verdictStyle: Record<string, string> = {
  calibrated: "text-emerald-400 border-emerald-400/40",
  too_strict: "text-amber-400 border-amber-400/40",
  too_loose: "text-destructive border-destructive/40",
  no_evidence: "text-muted-foreground border-border",
};

const verdictLabel: Record<string, string> = {
  calibrated: "matches reality",
  too_strict: "too strict",
  too_loose: "too loose",
  no_evidence: "no evidence yet",
};

type Form = {
  maxNullPct: number;
  maxDuplicatePct: number;
  minRowCount: number;
  maxMonthlyCostUsd: number;
  costTolerancePct: number;
  requirePreflight: boolean;
  blockOnFail: boolean;
  notes: string;
};

function GovernanceRulesPage() {
  const qc = useQueryClient();
  const getFn = useServerFn(getGovernanceRules);
  const saveFn = useServerFn(saveGovernanceRules);
  const evalFn = useServerFn(evaluateGovernanceRules);
  const gradeFn = useServerFn(gradeGovernanceOutcomes);

  const { data } = useQuery({ queryKey: ["governance-rules"], queryFn: () => getFn() });
  const { data: evaluation } = useQuery({
    queryKey: ["governance-rules-eval"],
    queryFn: () => evalFn(),
    refetchInterval: 30000,
  });
  const { data: calibration } = useQuery({
    queryKey: ["governance-calibration"],
    queryFn: () => gradeFn(),
    refetchInterval: 60000,
  });

  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!data || form) return;
    const r = data.rules;
    setForm({
      maxNullPct: Number(r.max_null_pct),
      maxDuplicatePct: Number(r.max_duplicate_pct),
      minRowCount: Number(r.min_row_count),
      maxMonthlyCostUsd: Number(r.max_monthly_cost_usd),
      costTolerancePct: Number(r.cost_tolerance_pct),
      requirePreflight: !!r.require_preflight,
      blockOnFail: !!r.block_on_fail,
      notes: r.notes ?? "",
    });
  }, [data, form]);

  const canEdit = data?.canEdit ?? false;

  function set<K extends keyof Form>(key: K, value: Form[K]) {
    setForm((f) => (f ? { ...f, [key]: value } : f));
  }

  async function onSave() {
    if (!form) return;
    setSaving(true);
    try {
      await saveFn({ data: form });
      toast.success("Governance rules saved for this workspace");
      await qc.invalidateQueries({ queryKey: ["governance-rules"] });
      await qc.invalidateQueries({ queryKey: ["governance-rules-eval"] });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save the rules");
    } finally {
      setSaving(false);
    }
  }

  const FIELD_FOR_RULE: Record<RuleKey, keyof Form> = {
    max_null_pct: "maxNullPct",
    max_duplicate_pct: "maxDuplicatePct",
    min_row_count: "minRowCount",
    max_monthly_cost_usd: "maxMonthlyCostUsd",
    cost_tolerance_pct: "costTolerancePct",
    require_preflight: "requirePreflight",
    block_on_fail: "blockOnFail",
  };

  function applySuggestion(g: RuleGrade) {
    if (g.suggested === undefined) return;
    set(FIELD_FOR_RULE[g.key], g.suggested as never);
    toast.success("Suggested value filled in — save the rules to keep it");
  }

  const numberField = (label: string, key: keyof Form, suffix: string, step = 1) => (
    <div className="space-y-1.5">
      <Label htmlFor={`governance-${key}`} className="text-xs">{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={`governance-${key}`}
          type="number"
          step={step}
          disabled={!canEdit || !form}
          value={form ? String(form[key] as number) : ""}
          onChange={(e) => set(key, Number(e.target.value) as never)}
        />
        <span className="text-xs text-muted-foreground w-16">{suffix}</span>
      </div>
    </div>
  );

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">Governance rules <SectionHelp title="Governance rules" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Thresholds for {data?.workspaceName || "this workspace"} only. Every dataset and deployment is graded
              against these numbers.
              {!canEdit && " You have view-only access to them."}
            </p>
          </div>

          <Card className="p-4 space-y-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Data quality thresholds</div>
            <div className="grid gap-4 sm:grid-cols-3">
              {numberField("Max null rate per column", "maxNullPct", "%", 0.5)}
              {numberField("Max duplicate rows", "maxDuplicatePct", "%", 0.5)}
              {numberField("Minimum rows", "minRowCount", "rows", 10)}
            </div>
          </Card>

          <Card className="p-4 space-y-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Cost tolerances</div>
            <div className="grid gap-4 sm:grid-cols-2">
              {numberField("Monthly cost ceiling", "maxMonthlyCostUsd", "USD", 10)}
              {numberField("Tolerance above ceiling", "costTolerancePct", "%", 1)}
            </div>
          </Card>

          <Card className="p-4 space-y-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Deployment policy</div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="governance-preflight" help="Check whether the selected cloud account can write and read a temporary object before loading real data.">Verify cloud sign-in before every load</Label>
                <div className="text-xs text-muted-foreground">
                  Delta checks the account can write and read before moving real data.
                </div>
              </div>
              <Switch
                id="governance-preflight"
                checked={form?.requirePreflight ?? true}
                disabled={!canEdit || !form}
                onCheckedChange={(v) => set("requirePreflight", v)}
              />
            </div>
            <div className="flex items-center justify-between gap-4">
              <div>
                <Label htmlFor="governance-block" help="When enabled, a failed governance check prevents deployment. When disabled, Delta warns you but can continue.">Block deployments when rules fail</Label>
                <div className="text-xs text-muted-foreground">
                  Off means Delta warns you but still lets the deployment run.
                </div>
              </div>
              <Switch
                id="governance-block"
                checked={form?.blockOnFail ?? false}
                disabled={!canEdit || !form}
                onCheckedChange={(v) => set("blockOnFail", v)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="governance-notes" className="text-xs">Notes for your team</Label>
              <Textarea
                id="governance-notes"
                rows={3}
                disabled={!canEdit || !form}
                value={form?.notes ?? ""}
                onChange={(e) => set("notes", e.target.value)}
                placeholder="Why these thresholds, and who to ask before changing them."
              />
            </div>
            {canEdit && (
              <Button onClick={onSave} disabled={saving || !form}>
                {saving ? "Saving…" : "Save rules"}
              </Button>
            )}
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground">
                Each rule graded against real deployments
              </div>
              {calibration && (
                <span className="text-xs text-muted-foreground">
                  {calibration.totals.deployments} deployment{calibration.totals.deployments === 1 ? "" : "s"} ·{" "}
                  {calibration.totals.succeeded} succeeded · {calibration.totals.failed} failed ·{" "}
                  {formatUsd(calibration.totals.spend)} spend
                  {calibration.overallScore !== null && ` · overall ${calibration.overallScore}/100 (${calibration.overallGrade})`}
                </span>
              )}
            </div>

            {!calibration && <div className="text-xs text-muted-foreground">Reading real deployment outcomes…</div>}

            {calibration && calibration.totals.deployments === 0 && (
              <div className="text-xs text-muted-foreground">
                No deployments yet. Once pipelines run in your clouds, each rule is graded against what actually
                happened, with a suggested value.
              </div>
            )}

            <div className="space-y-2">
              {(calibration?.grades ?? []).map((g) => (
                <div key={g.key} className="rounded-md border border-border/60 p-3 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm flex-1 min-w-0">{g.label}</span>
                    <span className="text-xs font-mono text-muted-foreground">
                      now {typeof g.current === "boolean" ? (g.current ? "on" : "off") : g.current}
                    </span>
                    <span className={cn("text-[10px] uppercase tracking-widest border rounded px-1.5 py-0.5", verdictStyle[g.verdict])}>
                      {verdictLabel[g.verdict]}
                    </span>
                    <span className="text-[10px] font-mono text-muted-foreground">{g.grade}</span>
                  </div>
                  <div className="text-xs text-muted-foreground">{g.summary}</div>
                  {g.evidence.length > 0 && (
                    <ul className="text-[11px] text-muted-foreground/80 space-y-0.5">
                      {g.evidence.map((e, i) => (
                        <li key={i}>· {e}</li>
                      ))}
                    </ul>
                  )}
                  {g.suggested !== undefined && canEdit && (
                    <Button size="sm" variant="outline" disabled={!form} onClick={() => applySuggestion(g)}>
                      Use{" "}
                      {typeof g.suggested === "boolean" ? (g.suggested ? "on" : "off") : String(g.suggested)}
                    </Button>
                  )}
                </div>
              ))}
            </div>
          </Card>

          <Card className="p-4 space-y-3">
            <div className="flex items-center justify-between">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground">Current compliance</div>
              {evaluation && (
                <span
                  className={cn(
                    "text-[10px] uppercase tracking-widest border rounded px-1.5 py-0.5",
                    evaluation.passed ? "text-emerald-400 border-emerald-400/40" : "text-destructive border-destructive/40",
                  )}
                >
                  {evaluation.passed ? "pass" : "fail"}
                </span>
              )}
            </div>

            {evaluation && (
              <div className="text-xs text-muted-foreground">
                Recorded costs: {formatUsd(evaluation.cost.totalSpend)} · limit: {formatUsd(evaluation.cost.ceiling)}{" "}
                (allowed overrun: {formatUsd(evaluation.cost.tolerance)}) —{" "}
                {evaluation.cost.withinCeiling
                  ? "within ceiling"
                  : evaluation.cost.withinTolerance
                    ? "over ceiling but inside tolerance"
                    : "over tolerance"}
                .
              </div>
            )}

            <div className="space-y-2">
              {(evaluation?.findings ?? []).map((f) => (
                <div key={f.datasetId} className="border-b border-border/40 pb-2 last:border-0">
                  <div className="flex items-center gap-2 text-sm">
                    {f.passed ? (
                      <CheckCircle2 className="size-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="size-3.5 text-destructive" />
                    )}
                    <span className="truncate">{f.name}</span>
                    <span className="text-xs text-muted-foreground ml-auto font-mono">
                      {f.rowCount.toLocaleString()} records · most missing values: {f.maxNullPct.toFixed(1)}% · duplicates:{" "}
                      {f.duplicatePct.toFixed(1)}%
                    </span>
                  </div>
                  {f.violations.map((v, i) => (
                    <div key={i} className="text-xs text-destructive mt-1 pl-5">
                      {v}
                    </div>
                  ))}
                </div>
              ))}
              {(evaluation?.findings ?? []).length === 0 && (
                <div className="text-sm text-muted-foreground">No datasets to grade yet.</div>
              )}
            </div>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}
