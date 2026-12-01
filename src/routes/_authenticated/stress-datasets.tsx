import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { ColumnTable, SampleRowsTable } from "@/components/DatasetSchema";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SYNTHETIC_DATASETS } from "@/tests/fixtures/datasets";
import { generateCsv } from "@/tests/fixtures/datasets";
import { profileText } from "@/lib/profiling";
import { columnNamesFrom, summarizeColumns, diffColumns, type Row } from "@/lib/dataset-columns";
import { listDatasets, getDataset } from "@/lib/datasets.functions";
import { getGovernanceRules, DEFAULT_RULES } from "@/lib/governance-rules.functions";
import { runStressFixture } from "@/lib/stress/harness";
import { gradeFixture, scoreTone, type FixtureGrade, type GovernanceRuleValues } from "@/lib/stress/governance";
import type { ColumnStat } from "@/lib/profiling";
import { cn } from "@/lib/utils";
import { ColumnHeading, Explained, SectionHelp } from "@/components/HelpText";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/_authenticated/stress-datasets")({
  head: () => ({
    meta: [
      { title: "Fixture explorer · Delta Stress Lab" },
      {
        name: "description",
        content: "Inspect every synthetic stress fixture's columns and rows and compare them against your real uploaded datasets.",
      },
      { property: "og:title", content: "Fixture explorer · Delta Stress Lab" },
      { property: "og:description", content: "Compare synthetic stress fixtures to your real datasets, column by column." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: FixtureExplorerPage,
});

function FixtureExplorerPage() {
  const [fixtureName, setFixtureName] = useState(SYNTHETIC_DATASETS[0]?.name ?? "");
  const [compareId, setCompareId] = useState<string>("none");

  const listFn = useServerFn(listDatasets);
  const getFn = useServerFn(getDataset);

  const { data: datasets } = useQuery({ queryKey: ["datasets"], queryFn: () => listFn({ data: {} }) });
  const { data: real } = useQuery({
    queryKey: ["dataset", compareId],
    queryFn: () => getFn({ data: { id: compareId } }),
    enabled: compareId !== "none",
  });

  const spec = SYNTHETIC_DATASETS.find((s) => s.name === fixtureName) ?? SYNTHETIC_DATASETS[0]!;

  const fixture = useMemo(() => {
    const csv = generateCsv(spec);
    const bytes = new TextEncoder().encode(csv).byteLength;
    const profile = profileText(spec.fileName, csv, { totalBytes: bytes, readBytes: bytes });
    const columns = summarizeColumns(profile.columnStats, profile.sampleRows);
    return { profile, columns, bytes, names: columnNamesFrom(profile.columnStats, profile.sampleRows) };
  }, [spec]);

  const realColumns = useMemo(() => {
    const stats = Array.isArray(real?.profile?.column_stats) ? (real!.profile!.column_stats as ColumnStat[]) : [];
    const rows = Array.isArray(real?.dataset?.sample_rows) ? (real!.dataset!.sample_rows as Row[]) : [];
    return summarizeColumns(stats, rows);
  }, [real]);

  const diffs = useMemo(
    () => (compareId === "none" ? [] : diffColumns(fixture.columns, realColumns)),
    [compareId, fixture.columns, realColumns],
  );

  const rulesFn = useServerFn(getGovernanceRules);
  const { data: governance } = useQuery({ queryKey: ["governance-rules"], queryFn: () => rulesFn() });
  const rules = (governance?.rules ?? DEFAULT_RULES) as GovernanceRuleValues;

  const grades = useMemo(() => {
    const map = new Map<string, FixtureGrade>();
    for (const s of SYNTHETIC_DATASETS) {
      try {
        map.set(s.name, gradeFixture(runStressFixture(s), rules));
      } catch {
        // a fixture that cannot be generated simply has no score
      }
    }
    return map;
  }, [rules]);

  const selectedGrade = grades.get(spec.name);
  const passing = [...grades.values()].filter((g) => g.passed).length;

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-5xl mx-auto space-y-5">
          <div>
            <h1 className="text-2xl font-semibold">Fixture explorer <SectionHelp title="Fixture explorer" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Explore generated test datasets and compare their columns, samples, and quality with your own data.
            </p>
          </div>

          <Card className="p-4 grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="fixture-choice" help="Choose a generated example dataset to inspect. Scores show how it compares with your workspace governance rules.">Generated test dataset</Label>
              <Select value={fixtureName} onValueChange={setFixtureName}>
                <SelectTrigger id="fixture-choice">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SYNTHETIC_DATASETS.map((s) => {
                    const g = grades.get(s.name);
                    return (
                      <SelectItem key={s.name} value={s.name}>
                        {s.name}
                        {g ? ` — ${g.score}/100 (${g.grade})` : ""}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="fixture-compare" help="Choose a dataset saved in this workspace to compare columns by name. None shows only the generated test data.">Compare with your dataset (optional)</Label>
              <Select value={compareId} onValueChange={setCompareId}>
                <SelectTrigger id="fixture-compare">
                  <SelectValue placeholder="None" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">None</SelectItem>
                  {(datasets ?? []).map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </Card>

          <Card className="p-4">
            <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">Test dataset summary</div>
            <div className="grid gap-3 sm:grid-cols-4 text-sm">
              <Stat label="Rows" value={fixture.profile.rowCount.toLocaleString()} />
              <Stat label="Columns" value={String(fixture.profile.columnCount)} />
              <Stat label="Size" value={`${(fixture.bytes / 1024).toFixed(1)} KB`} />
              <Stat label="Quality findings" value={String(fixture.profile.qualityIssues.length)} />
            </div>
            <div className="text-xs text-muted-foreground mt-3">
              Schema {spec.schema} · seed {spec.seed} · null rate {(spec.nullRate * 100).toFixed(0)}% · duplicate rate{" "}
              {(spec.duplicateRate * 100).toFixed(0)}% · cardinality ×{spec.cardinalityScale ?? 1} · skew exponent{" "}
              {spec.skewExponent ?? 1}
            </div>
          </Card>

          <Card className="p-4 space-y-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold">Governance score</h2>
                <p className="text-xs text-muted-foreground mt-0.5">
                  Every fixture is graded automatically against{" "}
                  <Link to="/governance-rules" className="underline">
                    your workspace rules
                  </Link>
                  {governance?.saved ? "" : " (workspace defaults — none saved yet)"}. {passing} of {grades.size} fixtures
                  currently meet every rule.
                </p>
              </div>
              {selectedGrade && <ScoreBadge score={selectedGrade.score} grade={selectedGrade.grade} />}
            </div>

            {selectedGrade && (
              <div className="space-y-1.5">
                {selectedGrade.checks.map((c) => (
                  <div
                    key={c.id}
                    className={cn(
                      "flex items-start justify-between gap-3 rounded-md border px-3 py-2 text-xs",
                      c.passed ? "border-emerald-500/30 bg-emerald-500/5" : "border-destructive/40 bg-destructive/5",
                    )}
                    title={c.explanation}
                  >
                    <div>
                      <div className="font-medium">{c.label}</div>
                      <div className="text-muted-foreground">{c.explanation}</div>
                    </div>
                    <span className={cn("font-semibold shrink-0", c.passed ? "text-emerald-500" : "text-destructive")}>
                      {c.passed ? "Pass" : "Fail"}
                    </span>
                  </div>
                ))}
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-muted/40 text-xs text-muted-foreground">
                  <tr>
                    <th className="text-left font-medium px-3 py-2"><ColumnHeading text="Fixture" /></th>
                    <th className="text-right font-medium px-3 py-2"><ColumnHeading text="Score" help="The test dataset's governance score out of 100. A score is not confirmation of a real cloud deployment." /></th>
                    <th className="text-left font-medium px-3 py-2"><ColumnHeading text="Grade" help="The grade derived from the governance score. Review individual rules to understand the result." /></th>
                    <th className="text-left font-medium px-3 py-2"><ColumnHeading text="Rules not met" help="The workspace rules this test dataset did not satisfy. All rules met means no checked rule failed." /></th>
                  </tr>
                </thead>
                <tbody>
                  {SYNTHETIC_DATASETS.map((s) => {
                    const g = grades.get(s.name);
                    if (!g) return null;
                    const tone = scoreTone(g.score);
                    return (
                      <tr
                        key={s.name}
                        className={cn("border-t border-border/40 cursor-pointer hover:bg-muted/30", s.name === spec.name && "bg-muted/40")}
                        onClick={() => setFixtureName(s.name)}
                      >
                        <td className="px-3 py-2">{s.name}</td>
                        <td
                          className={cn(
                            "px-3 py-2 text-right font-mono font-semibold",
                            tone === "pass" ? "text-emerald-500" : tone === "warn" ? "text-amber-500" : "text-destructive",
                          )}
                        >
                          {g.score}
                        </td>
                        <td className="px-3 py-2">{g.grade}</td>
                        <td className="px-3 py-2 text-xs text-muted-foreground">
                          {g.failed.length === 0 ? "All rules met" : g.failed.map((f) => f.label).join(", ")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <ColumnTable columns={fixture.columns} note="Profiled from the generated fixture, exactly as the harness sees it." />

          <SampleRowsTable
            columnNames={fixture.names}
            rows={fixture.profile.sampleRows}
            note={`First ${fixture.profile.sampleRows.length} generated rows.`}
          />

          {compareId !== "none" && (
            <Card className="p-0 overflow-hidden">
              <div className="px-4 py-3 border-b border-border/60">
                <h2 className="text-sm font-semibold">Fixture vs {real?.dataset?.name ?? "dataset"}</h2>
                <p className="text-xs text-muted-foreground">
                  Columns are matched by name. Highlighted columns are missing from one dataset or have different data types.
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-muted/40 text-xs text-muted-foreground">
                    <tr>
                      <th className="text-left font-medium px-4 py-2"><ColumnHeading text="Column" /></th>
                      <th className="text-left font-medium px-4 py-2"><ColumnHeading text="Test data type" help="The type detected for this column in the generated test dataset." /></th>
                      <th className="text-left font-medium px-4 py-2"><ColumnHeading text="Your data type" help="The recorded or sample-inferred type for this column in your saved dataset." /></th>
                      <th className="text-right font-medium px-4 py-2"><ColumnHeading text="Test missing values (%)" help="The percentage of missing values in the generated test column." /></th>
                      <th className="text-right font-medium px-4 py-2"><ColumnHeading text="Your missing values (%)" help="The percentage of missing values recorded or inferred from the saved sample for your column." /></th>
                    </tr>
                  </thead>
                  <tbody>
                    {diffs.map((d) => (
                      <tr
                        key={d.name}
                        className={cn("border-t border-border/40", (!d.inA || !d.inB || !d.typeMatches) && "bg-amber-500/5")}
                      >
                        <td className="px-4 py-2 font-mono text-xs">{d.name}</td>
                        <td className="px-4 py-2 text-xs">{d.typeA ?? "—"}</td>
                        <td className="px-4 py-2 text-xs">{d.typeB ?? "—"}</td>
                        <td className="px-4 py-2 text-right text-xs font-mono">
                          {typeof d.nullPctA === "number" ? `${d.nullPctA.toFixed(1)}%` : "—"}
                        </td>
                        <td className="px-4 py-2 text-right text-xs font-mono">
                          {typeof d.nullPctB === "number" ? `${d.nullPctB.toFixed(1)}%` : "—"}
                        </td>
                      </tr>
                    ))}
                    {diffs.length === 0 && (
                      <tr>
                        <td className="px-4 py-3 text-sm text-muted-foreground" colSpan={5}>
                          That dataset has no stored columns to compare yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          )}
        </div>
      </div>
    </AppShell>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label === "Quality findings" ? <Explained label={label} help="The number of issues detected in this generated dataset's profile. Review column statistics and governance checks for details.">{label}</Explained> : label}</div>
      <div className="text-lg font-semibold">{value}</div>
    </div>
  );
}

function ScoreBadge({ score, grade }: { score: number; grade: string }) {
  const tone = scoreTone(score);
  return (
    <div
      className={cn(
        "shrink-0 rounded-lg border px-3 py-2 text-center",
        tone === "pass"
          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-500"
          : tone === "warn"
            ? "border-amber-500/40 bg-amber-500/10 text-amber-500"
            : "border-destructive/40 bg-destructive/10 text-destructive",
      )}
    >
      <div className="text-xl font-semibold leading-none">{score}</div>
      <div className="text-[10px] uppercase tracking-widest mt-1">Grade {grade}</div>
    </div>
  );
}
