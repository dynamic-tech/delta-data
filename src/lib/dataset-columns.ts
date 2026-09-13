/**
 * Pure helpers for describing a dataset's columns from whatever we have on hand:
 * a saved profile, stored sample rows, or both. Shared by the dataset explorer,
 * the catalog and the Stress Lab fixture explorer.
 */
import type { ColumnStat } from "@/lib/profiling";

export type Row = Record<string, unknown>;

export type ColumnSummary = {
  name: string;
  type: string;
  nullPct: number;
  distinct: number;
  min?: number | undefined;
  max?: number | undefined;
  mean?: number | undefined;
};

const isBlank = (v: unknown) => v === null || v === undefined || v === "";

export function inferType(values: unknown[]): string {
  const present = values.filter((v) => !isBlank(v));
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

export function columnNamesFrom(stats: ColumnStat[], sampleRows: Row[]): string[] {
  if (stats.length > 0) return stats.map((s) => s.name);
  return Array.from(new Set(sampleRows.flatMap((r) => Object.keys(r ?? {}))));
}

export function summarizeColumns(stats: ColumnStat[], sampleRows: Row[]): ColumnSummary[] {
  return columnNamesFrom(stats, sampleRows).map((name) => {
    const stat = stats.find((s) => s.name === name);
    const values = sampleRows.map((r) => r?.[name]);
    const nullPct =
      stat?.nullPct ??
      (sampleRows.length ? (values.filter(isBlank).length / sampleRows.length) * 100 : 0);
    const distinct = stat?.distinct ?? new Set(values.map((v) => String(v))).size;
    const type =
      stat && stat.inferredType !== "unknown"
        ? stat.inferredType === "numeric"
          ? "number"
          : stat.inferredType
        : inferType(values);
    return { name, type, nullPct, distinct, min: stat?.min, max: stat?.max, mean: stat?.mean };
  });
}

export type ColumnDiff = {
  name: string;
  inA: boolean;
  inB: boolean;
  typeA?: string | undefined;
  typeB?: string | undefined;
  nullPctA?: number | undefined;
  nullPctB?: number | undefined;
  typeMatches: boolean;
};

/** Aligns two column sets by name so a fixture can be compared to a real dataset. */
export function diffColumns(a: ColumnSummary[], b: ColumnSummary[]): ColumnDiff[] {
  const names = Array.from(new Set([...a.map((c) => c.name), ...b.map((c) => c.name)]));
  return names.map((name) => {
    const ca = a.find((c) => c.name === name);
    const cb = b.find((c) => c.name === name);
    return {
      name,
      inA: !!ca,
      inB: !!cb,
      typeA: ca?.type,
      typeB: cb?.type,
      nullPctA: ca?.nullPct,
      nullPctB: cb?.nullPct,
      typeMatches: !!ca && !!cb && ca.type === cb.type,
    };
  });
}
