/**
 * Pure dataset profiling used by the chat uploader and by the regression suite.
 * No browser or server APIs so it can run anywhere (browser, worker, vitest).
 */

export type ColumnStat = {
  name: string;
  inferredType: "numeric" | "string" | "unknown";
  nullPct: number;
  distinct: number;
  min?: number;
  max?: number;
  mean?: number;
};

export type QualityIssue = {
  column?: string;
  kind: "high_null_rate" | "constant_column" | "duplicate_rows" | "parse_error" | "mixed_types";
  value?: number | string;
};

export type CleaningProposal = {
  column?: string;
  action: "drop_column" | "impute_null" | "dedupe_rows" | "trim_whitespace" | "cast_numeric";
  reason: string;
  destructive: boolean;
};

export type DatasetProfile = {
  sampleRows: Record<string, unknown>[];
  rowCount: number;
  columnCount: number;
  columnStats: ColumnStat[];
  qualityIssues: QualityIssue[];
};

export function splitCsvLine(line: string, delim: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else inQ = !inQ;
    } else if (c === delim && !inQ) {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

export function profileJsonText(text: string): DatasetProfile {
  try {
    const parsed = JSON.parse(text);
    const arr = Array.isArray(parsed) ? parsed : [parsed];
    const sample = arr.slice(0, 20) as Record<string, unknown>[];
    const cols = Array.from(new Set(sample.flatMap((r) => Object.keys(r ?? {}))));
    return {
      sampleRows: sample,
      rowCount: arr.length,
      columnCount: cols.length,
      columnStats: cols.map((c) => ({ name: c, inferredType: "unknown", nullPct: 0, distinct: 0 })),
      qualityIssues: [],
    };
  } catch {
    return {
      sampleRows: [],
      rowCount: 0,
      columnCount: 0,
      columnStats: [],
      qualityIssues: [{ kind: "parse_error" }],
    };
  }
}

/** Profile delimited text. `totalBytes`/`readBytes` let the caller extrapolate the row count for truncated reads. */
export function profileDelimitedText(
  text: string,
  opts: { delimiter?: string; totalBytes?: number; readBytes?: number; maxRows?: number } = {},
): DatasetProfile {
  const delim = opts.delimiter ?? ",";
  const maxRows = opts.maxRows ?? 5000;
  const lines = text.split(/\r?\n/).filter((l) => l.length > 0);
  if (lines.length === 0) {
    return { sampleRows: [], rowCount: 0, columnCount: 0, columnStats: [], qualityIssues: [] };
  }
  const header = splitCsvLine(lines[0], delim);
  const rows: Record<string, string>[] = [];
  for (let i = 1; i < Math.min(lines.length, maxRows); i++) {
    const cells = splitCsvLine(lines[i], delim);
    const row: Record<string, string> = {};
    header.forEach((h, j) => (row[h] = cells[j] ?? ""));
    rows.push(row);
  }

  const columnStats: ColumnStat[] = header.map((col) => {
    const values = rows.map((r) => r[col] ?? "");
    const nulls = values.filter((v) => v === "" || v == null).length;
    const distinct = new Set(values).size;
    const nonEmpty = values.filter((v) => v !== "");
    const nums = nonEmpty.map((v) => Number(v)).filter((n) => Number.isFinite(n));
    const isNumeric = nonEmpty.length > 0 && nums.length > nonEmpty.length * 0.8;
    const stat: ColumnStat = {
      name: col,
      inferredType: isNumeric ? "numeric" : "string",
      nullPct: rows.length ? +((nulls / rows.length) * 100).toFixed(2) : 0,
      distinct,
    };
    if (isNumeric && nums.length) {
      stat.min = Math.min(...nums);
      stat.max = Math.max(...nums);
      stat.mean = +(nums.reduce((a, b) => a + b, 0) / nums.length).toFixed(4);
    }
    return stat;
  });

  const qualityIssues: QualityIssue[] = [];
  for (const s of columnStats) {
    if (s.nullPct > 20) qualityIssues.push({ column: s.name, kind: "high_null_rate", value: s.nullPct });
    if (s.distinct === 1) qualityIssues.push({ column: s.name, kind: "constant_column" });
  }
  const seen = new Set<string>();
  let duplicates = 0;
  for (const r of rows) {
    const key = header.map((h) => r[h] ?? "").join("\u0001");
    if (seen.has(key)) duplicates++;
    else seen.add(key);
  }
  if (duplicates > 0) qualityIssues.push({ kind: "duplicate_rows", value: duplicates });

  const truncated = !!(opts.totalBytes && opts.readBytes && opts.totalBytes > opts.readBytes);
  const rowCount = truncated
    ? Math.round((rows.length / Math.max(opts.readBytes!, 1)) * opts.totalBytes!)
    : rows.length;

  return { sampleRows: rows.slice(0, 20), rowCount, columnCount: header.length, columnStats, qualityIssues };
}

export function profileText(
  fileName: string,
  text: string,
  opts: { totalBytes?: number; readBytes?: number } = {},
): DatasetProfile {
  const ext = fileName.split(".").pop()?.toLowerCase();
  if (ext === "json") return profileJsonText(text);
  return profileDelimitedText(text, { delimiter: ext === "tsv" ? "\t" : ",", ...opts });
}

/** Non-destructive-first cleaning proposals derived from a profile. */
export function proposeCleaning(profile: DatasetProfile): CleaningProposal[] {
  const out: CleaningProposal[] = [];
  for (const issue of profile.qualityIssues) {
    if (issue.kind === "high_null_rate") {
      out.push({
        column: issue.column,
        action: "impute_null",
        reason: `${issue.column} is ${issue.value}% null — flag or default rather than dropping rows`,
        destructive: false,
      });
    }
    if (issue.kind === "constant_column") {
      out.push({
        column: issue.column,
        action: "drop_column",
        reason: `${issue.column} has a single distinct value and carries no signal`,
        destructive: true,
      });
    }
    if (issue.kind === "duplicate_rows") {
      out.push({
        action: "dedupe_rows",
        reason: `${issue.value} exact duplicate rows detected — de-duplicate in silver, keep bronze raw`,
        destructive: true,
      });
    }
  }
  for (const s of profile.columnStats) {
    if (s.inferredType === "string" && s.distinct > 0 && s.nullPct < 100) {
      // whitespace normalisation is always safe and representation-preserving
      out.push({
        column: s.name,
        action: "trim_whitespace",
        reason: `Normalise surrounding whitespace on ${s.name} without altering values`,
        destructive: false,
      });
      break;
    }
  }
  return out;
}
