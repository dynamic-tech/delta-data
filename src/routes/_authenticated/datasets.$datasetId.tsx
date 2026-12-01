import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { getDataset } from "@/lib/datasets.functions";
import { Card } from "@/components/ui/card";
import type { ColumnStat } from "@/lib/profiling";
import { ArrowLeft } from "lucide-react";
import { ColumnHeading, SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/datasets/$datasetId")({
  head: () => ({
    meta: [
      { title: "Dataset details · Delta" },
      { name: "description", content: "Columns, data types, and sample rows for this dataset." },
      { property: "og:title", content: "Dataset details · Delta" },
      { property: "og:description", content: "Columns, data types, and sample rows for this dataset." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: DatasetDetailPage,
});

type Row = Record<string, unknown>;

function inferType(values: unknown[]): string {
  const present = values.filter((v) => v !== null && v !== undefined && v !== "");
  if (present.length === 0) return "unknown";
  if (present.every((v) => typeof v === "boolean" || v === "true" || v === "false")) return "boolean";
  if (present.every((v) => typeof v === "number" || (typeof v === "string" && v.trim() !== "" && !isNaN(Number(v))))) {
    return present.every((v) => Number.isInteger(Number(v))) ? "integer" : "number";
  }
  if (present.every((v) => typeof v === "string" && !isNaN(Date.parse(v)) && /\d{4}-\d{2}-\d{2}|\/|:/.test(v))) {
    return "timestamp";
  }
  return "string";
}

function cell(v: unknown) {
  if (v === null || v === undefined || v === "") return <span className="text-muted-foreground" title="Missing value or empty text">Empty</span>;
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.length > 60 ? <span title={s}>{s.slice(0, 60)}…</span> : s;
}

function DatasetDetailPage() {
  const { datasetId } = Route.useParams();
  const getFn = useServerFn(getDataset);
  const { data, isLoading, error } = useQuery({
    queryKey: ["dataset", datasetId],
    queryFn: () => getFn({ data: { id: datasetId } }),
  });

  const dataset = data?.dataset;
  const sampleRows = (Array.isArray(dataset?.sample_rows) ? (dataset?.sample_rows as Row[]) : []) ?? [];
  const stats = (Array.isArray(data?.profile?.column_stats) ? (data?.profile?.column_stats as ColumnStat[]) : []) ?? [];

  const columnNames =
    stats.length > 0
      ? stats.map((s) => s.name)
      : Array.from(new Set(sampleRows.flatMap((r) => Object.keys(r ?? {}))));

  const columns = columnNames.map((name) => {
    const stat = stats.find((s) => s.name === name);
    const values = sampleRows.map((r) => r?.[name]);
    const nullPct =
      stat?.nullPct ??
      (sampleRows.length
        ? (values.filter((v) => v === null || v === undefined || v === "").length / sampleRows.length) * 100
        : 0);
    const distinct = stat?.distinct ?? new Set(values.map((v) => String(v))).size;
    const type =
      stat && stat.inferredType !== "unknown"
        ? stat.inferredType === "numeric"
          ? "number"
          : stat.inferredType
        : inferType(values);
    return { name, type, nullPct, distinct, min: stat?.min, max: stat?.max, mean: stat?.mean };
  });

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-5xl mx-auto space-y-5">
          <Link to="/datasets" className="text-xs text-muted-foreground hover:text-foreground inline-flex items-center gap-1">
            <ArrowLeft className="size-3" /> All datasets
          </Link>

          {isLoading && <div className="text-sm text-muted-foreground">Loading dataset…</div>}
          {error && <div className="text-sm text-destructive">{(error as Error).message}</div>}

          {dataset && (
            <>
              <div>
                <h1 className="text-2xl font-semibold">{dataset.name}</h1>
                <p className="text-sm text-muted-foreground mt-1">
                  {dataset.row_count ?? "—"} rows · {dataset.column_count ?? columns.length} columns ·{" "}
                  {readableValue(dataset.source_type)} · added {new Date(dataset.created_at).toLocaleString()}
                </p>
                {dataset.description && <p className="text-sm mt-2">{dataset.description}</p>}
              </div>

              <Card className="p-0 overflow-hidden">
                <div className="px-4 py-3 border-b border-border/60">
                  <h2 className="text-sm font-semibold">Columns & data types <SectionHelp title="Columns & data types" /></h2>
                  <p className="text-xs text-muted-foreground">
                    {stats.length > 0
                      ? "Types and statistics from the saved profile."
                      : "Types inferred from the stored sample rows."}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">— means the statistic is not available.</p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="text-left font-medium px-4 py-2"><ColumnHeading text="Column" /></th>
                        <th className="text-left font-medium px-4 py-2"><ColumnHeading text="Type" /></th>
                        <th className="text-right font-medium px-4 py-2"><ColumnHeading text="Null %" /></th>
                        <th className="text-right font-medium px-4 py-2"><ColumnHeading text="Distinct" /></th>
                        <th className="text-right font-medium px-4 py-2"><ColumnHeading text="Min" /></th>
                        <th className="text-right font-medium px-4 py-2"><ColumnHeading text="Max" /></th>
                        <th className="text-right font-medium px-4 py-2"><ColumnHeading text="Mean" /></th>
                      </tr>
                    </thead>
                    <tbody>
                      {columns.map((c) => (
                        <tr key={c.name} className="border-t border-border/40">
                          <td className="px-4 py-2 font-mono text-xs">{c.name}</td>
                          <td className="px-4 py-2 text-xs">{c.type}</td>
                          <td className="px-4 py-2 text-right text-xs font-mono">{c.nullPct.toFixed(1)}%</td>
                          <td className="px-4 py-2 text-right text-xs font-mono">{c.distinct}</td>
                          <td className="px-4 py-2 text-right text-xs font-mono">{c.min ?? "—"}</td>
                          <td className="px-4 py-2 text-right text-xs font-mono">{c.max ?? "—"}</td>
                          <td className="px-4 py-2 text-right text-xs font-mono">
                            {typeof c.mean === "number" ? c.mean.toFixed(2) : "—"}
                          </td>
                        </tr>
                      ))}
                      {columns.length === 0 && (
                        <tr>
                          <td className="px-4 py-3 text-sm text-muted-foreground" colSpan={7}>
                            No column information stored for this dataset yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card className="p-0 overflow-hidden">
                <div className="px-4 py-3 border-b border-border/60">
                  <h2 className="text-sm font-semibold">Sample rows <SectionHelp title="Sample rows" /></h2>
                  <p className="text-xs text-muted-foreground">
                    {sampleRows.length > 0
                      ? `First ${sampleRows.length} row${sampleRows.length === 1 ? "" : "s"} saved with this dataset.`
                      : "No sample rows were stored for this dataset."}
                  </p>
                </div>
                {sampleRows.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-muted/40 text-xs text-muted-foreground">
                        <tr>
                          {columnNames.map((n) => (
                            <th key={n} className="text-left font-medium px-3 py-2 whitespace-nowrap">
                              {n}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sampleRows.map((r, i) => (
                          <tr key={i} className="border-t border-border/40">
                            {columnNames.map((n) => (
                              <td key={n} className="px-3 py-2 text-xs font-mono whitespace-nowrap">
                                {cell(r?.[n])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>

              {Array.isArray(data?.profile?.quality_issues) && (data!.profile!.quality_issues as unknown[]).length > 0 && (
                <Card className="p-4">
                  <h2 className="text-sm font-semibold mb-2">Quality findings <SectionHelp title="Quality findings" /></h2>
                  <ul className="text-xs text-muted-foreground space-y-1">
                    {(data!.profile!.quality_issues as Array<{ kind: string; column?: string; value?: unknown }>).map(
                      (q, i) => (
                        <li key={i} className="font-mono">
                          {readableValue(q.kind)}
                          {q.column ? ` · ${q.column}` : ""}
                          {q.value !== undefined ? ` · ${String(q.value)}` : ""}
                        </li>
                      ),
                    )}
                  </ul>
                </Card>
              )}
            </>
          )}
        </div>
      </div>
    </AppShell>
  );
}
