import { Card } from "@/components/ui/card";
import type { ColumnSummary, Row } from "@/lib/dataset-columns";
import { ColumnHeading, SectionHelp } from "@/components/HelpText";

export function cell(v: unknown) {
  if (v === null || v === undefined || v === "") return <span className="text-muted-foreground" title="Missing value or empty text">Empty</span>;
  const s = typeof v === "object" ? JSON.stringify(v) : String(v);
  return s.length > 60 ? <span title={s}>{s.slice(0, 60)}…</span> : s;
}

export function ColumnTable({ columns, note }: { columns: ColumnSummary[]; note?: string }) {
  return (
    <Card className="p-0 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/60">
        <h2 className="text-sm font-semibold">Columns &amp; data types <SectionHelp title="Columns & data types" /></h2>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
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
                  No column information stored yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function SampleRowsTable({
  columnNames,
  rows,
  title = "Sample rows",
  note,
}: {
  columnNames: string[];
  rows: Row[];
  title?: string;
  note?: string;
}) {
  return (
    <Card className="p-0 overflow-hidden">
      <div className="px-4 py-3 border-b border-border/60">
        <h2 className="text-sm font-semibold">{title} <SectionHelp title="Sample rows" /></h2>
        <p className="text-xs text-muted-foreground">
          {note ??
            (rows.length > 0
              ? `First ${rows.length} row${rows.length === 1 ? "" : "s"}.`
              : "No sample rows available.")}
        </p>
      </div>
      {rows.length > 0 && (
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
              {rows.map((r, i) => (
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
  );
}
