export type Dialect = "bigquery" | "athena" | "synapse";

export type ColType = "string" | "integer" | "float" | "boolean" | "timestamp" | "date";

export type Col = { name: string; type: ColType };

export type PipelineStep = {
  id: string;
  layer: "silver" | "gold";
  name: string;
  sql: string;
  target: { database: string; table: string };
};

export function dialectForProvider(provider: string): Dialect {
  if (provider === "gcp") return "bigquery";
  if (provider === "aws") return "athena";
  return "synapse";
}

export function quoteIdent(dialect: Dialect, name: string) {
  if (dialect === "bigquery") return "`" + name.replace(/`/g, "") + "`";
  if (dialect === "athena") return '"' + name.replace(/"/g, "") + '"';
  return "[" + name.replace(/[[\]]/g, "") + "]";
}

export function qualified(dialect: Dialect, database: string, table: string) {
  if (dialect === "bigquery") return "`" + `${database}.${table}`.replace(/`/g, "") + "`";
  if (dialect === "athena") return `"${database}"."${table}"`;
  return `[${database}].[dbo].[${table}]`;
}

function castExpr(dialect: Dialect, col: Col) {
  const id = quoteIdent(dialect, col.name);
  const isText = ["string", "varchar", "text", "char"].includes(String(col.type).toLowerCase());
  const trimmed =
    isText
      ? dialect === "synapse"
        ? `NULLIF(LTRIM(RTRIM(CAST(${id} AS NVARCHAR(4000)))), '')`
        : `NULLIF(TRIM(CAST(${id} AS ${dialect === "athena" ? "VARCHAR" : "STRING"})), '')`
      : null;
  if (trimmed) return `${trimmed} AS ${id}`;

  const target: Record<ColType, Record<Dialect, string>> = {
    string: { bigquery: "STRING", athena: "VARCHAR", synapse: "NVARCHAR(4000)" },
    integer: { bigquery: "INT64", athena: "BIGINT", synapse: "BIGINT" },
    float: { bigquery: "FLOAT64", athena: "DOUBLE", synapse: "FLOAT" },
    boolean: { bigquery: "BOOL", athena: "BOOLEAN", synapse: "BIT" },
    timestamp: { bigquery: "TIMESTAMP", athena: "TIMESTAMP", synapse: "DATETIME2" },
    date: { bigquery: "DATE", athena: "DATE", synapse: "DATE" },
  };
  const normalized: ColType = (
    {
      string: "string", varchar: "string", text: "string", char: "string",
      integer: "integer", int: "integer", bigint: "integer", smallint: "integer", long: "integer",
      float: "float", double: "float", decimal: "float", numeric: "float", real: "float", number: "float",
      boolean: "boolean", bool: "boolean",
      timestamp: "timestamp", datetime: "timestamp", timestamptz: "timestamp",
      date: "date",
    } as Record<string, ColType>
  )[String(col.type).toLowerCase()] ?? "string";
  const t = target[normalized][dialect];
  if (dialect === "synapse" && normalized === "boolean") {
    return `CASE LOWER(LTRIM(RTRIM(CAST(${id} AS VARCHAR(10))))) WHEN 'true' THEN CAST(1 AS BIT) WHEN 'false' THEN CAST(0 AS BIT) ELSE TRY_CAST(${id} AS BIT) END AS ${id}`;
  }
  if (dialect === "bigquery") return `SAFE_CAST(${id} AS ${t}) AS ${id}`;
  if (dialect === "athena") return `TRY_CAST(${id} AS ${t}) AS ${id}`;
  return `TRY_CAST(${id} AS ${t}) AS ${id}`;
}

function nowExpr(dialect: Dialect) {
  if (dialect === "synapse") return "SYSUTCDATETIME()";
  return "CURRENT_TIMESTAMP";
}

function serverlessView(target: { database: string; table: string }, query: string) {
  const view = `[dbo].${quoteIdent("synapse", target.table)}`;
  const objectName = `dbo.${target.table}`.replace(/'/g, "''");
  const definition = `CREATE VIEW ${view} AS\n${query};`.replace(/'/g, "''");
  return `USE ${quoteIdent("synapse", target.database)};
IF OBJECT_ID(N'${objectName}', 'V') IS NOT NULL DROP VIEW ${view};
EXEC(N'${definition}');`;
}

export function serverlessSqlForStep(sql: string, target: { database: string; table: string }) {
  const legacy = sql.trim().match(/^IF OBJECT_ID\('[^\n]*', 'U'\) IS NOT NULL DROP TABLE [^\n]*;\s*SELECT \* INTO [^\n]* FROM \(\s*([\s\S]*)\s*\) AS [sg];$/);
  return legacy ? serverlessView(target, legacy[1].trim()) : sql;
}

export function athenaSqlForStep(sql: string) {
  return sql.replace(/^CREATE OR REPLACE TABLE ("[^"\n]+"\."[^"\n]+") AS\s/i, "CREATE OR REPLACE VIEW $1 AS\n").replace(/\bCAST\(("[^"\n]+") AS STRING\)/g, "CAST($1 AS VARCHAR)");
}

/** Bronze -> Silver: typed, trimmed, de-duplicated, audit column added. Raw bronze is never mutated. */
export function buildSilverSql(opts: {
  dialect: Dialect;
  source: { database: string; table: string };
  target: { database: string; table: string };
  columns: Col[];
  dedupeKeys?: string[];
  orderBy?: string | null;
}) {
  const { dialect, columns } = opts;
  const src = qualified(dialect, opts.source.database, opts.source.table);
  const tgt = qualified(dialect, opts.target.database, opts.target.table);
  const selectList = columns.map((c) => "    " + castExpr(dialect, c)).join(",\n");
  const keys = (opts.dedupeKeys ?? []).filter(Boolean);

  let body: string;
  if (keys.length > 0) {
    const partition = keys.map((k) => quoteIdent(dialect, k)).join(", ");
    const order = opts.orderBy ? quoteIdent(dialect, opts.orderBy) + " DESC" : partition;
    body = `WITH typed AS (
  SELECT
${selectList}
  FROM ${src}
), ranked AS (
  SELECT typed.*, ROW_NUMBER() OVER (PARTITION BY ${partition} ORDER BY ${order}) AS _rn
  FROM typed
)
SELECT ${columns.map((c) => quoteIdent(dialect, c.name)).join(", ")}, ${nowExpr(dialect)} AS _silver_loaded_at
FROM ranked
WHERE _rn = 1`;
  } else {
    body = `SELECT
${selectList},
    ${nowExpr(dialect)} AS _silver_loaded_at
FROM ${src}`;
  }

  if (dialect === "synapse") {
    return serverlessView(opts.target, body);
  }
  return `CREATE OR REPLACE ${dialect === "athena" ? "VIEW" : "TABLE"} ${tgt} AS
${body};`;
}

/** Silver -> Gold: business aggregate / star-fact grain. */
export function buildGoldSql(opts: {
  dialect: Dialect;
  source: { database: string; table: string };
  target: { database: string; table: string };
  dimensions: string[];
  measures: { column: string; agg: "sum" | "avg" | "min" | "max" | "count" | "count_distinct"; alias?: string }[];
  filter?: string | null;
}) {
  const { dialect } = opts;
  const src = qualified(dialect, opts.source.database, opts.source.table);
  const tgt = qualified(dialect, opts.target.database, opts.target.table);
  const dims = opts.dimensions.map((d) => quoteIdent(dialect, d));
  const measures = opts.measures.map((m) => {
    const id = quoteIdent(dialect, m.column);
    const alias = quoteIdent(dialect, m.alias ?? `${m.agg}_${m.column}`);
    const expr =
      m.agg === "count_distinct" ? `COUNT(DISTINCT ${id})` : `${m.agg.toUpperCase()}(${id})`;
    return `${expr} AS ${alias}`;
  });
  const selectList = [...dims, ...measures, `COUNT(*) AS ${quoteIdent(dialect, "row_count")}`].join(",\n    ");
  const body = `SELECT
    ${selectList}
FROM ${src}
${opts.filter ? `WHERE ${opts.filter}\n` : ""}${dims.length ? `GROUP BY ${dims.join(", ")}` : ""}`;

  if (dialect === "synapse") {
    return serverlessView(opts.target, body);
  }
  return `CREATE OR REPLACE ${dialect === "athena" ? "VIEW" : "TABLE"} ${tgt} AS
${body};`;
}

/** Incremental MERGE (CDC-style upsert) from a source table into a target table. */
export function buildMergeSql(opts: {
  dialect: Dialect;
  source: { database: string; table: string };
  target: { database: string; table: string };
  columns: Col[];
  mergeKeys: string[];
  watermarkColumn?: string | null;
  watermarkValue?: string | null;
  softDelete?: boolean;
}) {
  const { dialect, columns, mergeKeys } = opts;
  if (dialect === "synapse") {
    throw new Error("Synapse serverless SQL does not support MERGE. Use a full view refresh, Spark, or a dedicated SQL pool for incremental writes.");
  }
  if (dialect === "athena") throw new Error("Incremental MERGE requires an Athena Iceberg table. This CSV lake path uses views; use full refresh or provision an Iceberg pipeline first.");
  const src = qualified(dialect, opts.source.database, opts.source.table);
  const tgt = qualified(dialect, opts.target.database, opts.target.table);
  const q = (n: string) => quoteIdent(dialect, n);
  const where =
    opts.watermarkColumn && opts.watermarkValue
      ? `WHERE ${q(opts.watermarkColumn)} > ${dialect === "bigquery" ? `TIMESTAMP('${opts.watermarkValue}')` : `CAST('${opts.watermarkValue}' AS TIMESTAMP)`}`
      : "";
  const on = mergeKeys.map((k) => `T.${q(k)} = S.${q(k)}`).join(" AND ");
  const updates = columns
    .filter((c) => !mergeKeys.includes(c.name))
    .map((c) => `T.${q(c.name)} = S.${q(c.name)}`)
    .join(",\n    ");
  const insertCols = columns.map((c) => q(c.name)).join(", ");
  const insertVals = columns.map((c) => `S.${q(c.name)}`).join(", ");

  const merge = `MERGE ${tgt} AS T
USING (
  SELECT ${columns.map((c) => q(c.name)).join(", ")}
  FROM ${src}
  ${where}
) AS S
ON ${on}
WHEN MATCHED THEN UPDATE SET
    ${updates}
WHEN NOT MATCHED THEN INSERT (${insertCols}) VALUES (${insertVals})`;

  return merge + ";";
}

/** Append-only incremental insert (no keys available). */
export function buildAppendSql(opts: {
  dialect: Dialect;
  source: { database: string; table: string };
  target: { database: string; table: string };
  columns: Col[];
  watermarkColumn?: string | null;
  watermarkValue?: string | null;
}) {
  const { dialect } = opts;
  if (dialect === "synapse") {
    throw new Error("Synapse serverless SQL does not support INSERT. Land new files in the lake and query them through a view, or use Spark or a dedicated SQL pool.");
  }
  if (dialect === "athena") throw new Error("Incremental INSERT requires a writable Athena table. This CSV lake path uses views; use full refresh or provision an Iceberg pipeline first.");
  const q = (n: string) => quoteIdent(dialect, n);
  const cols = opts.columns.map((c) => q(c.name)).join(", ");
  const where =
    opts.watermarkColumn && opts.watermarkValue
      ? `WHERE ${q(opts.watermarkColumn)} > ${dialect === "bigquery" ? `TIMESTAMP('${opts.watermarkValue}')` : `CAST('${opts.watermarkValue}' AS TIMESTAMP)`}`
      : "";
  return `INSERT INTO ${qualified(dialect, opts.target.database, opts.target.table)} (${cols})
SELECT ${cols} FROM ${qualified(dialect, opts.source.database, opts.source.table)}
${where};`;
}

export type QualityCheckKind = "not_null" | "unique" | "accepted_range" | "row_count_min" | "freshness";

/** Returns a single-row SQL probe returning a column named metric. */
export function buildQualitySql(opts: {
  dialect: Dialect;
  object: { database: string; table: string };
  kind: QualityCheckKind;
  column?: string | null;
  config?: Record<string, unknown>;
}) {
  const { dialect } = opts;
  const t = qualified(dialect, opts.object.database, opts.object.table);
  const q = (n: string) => quoteIdent(dialect, n);
  const col = opts.column ? q(opts.column) : null;
  switch (opts.kind) {
    case "not_null":
      return `SELECT COUNT(*) AS metric FROM ${t} WHERE ${col} IS NULL`;
    case "unique":
      return `SELECT COUNT(*) AS metric FROM (SELECT ${col} FROM ${t} GROUP BY ${col} HAVING COUNT(*) > 1) d`;
    case "accepted_range": {
      const min = Number(opts.config?.["min"] ?? Number.NEGATIVE_INFINITY);
      const max = Number(opts.config?.["max"] ?? Number.POSITIVE_INFINITY);
      const conds: string[] = [];
      if (Number.isFinite(min)) conds.push(`${col} < ${min}`);
      if (Number.isFinite(max)) conds.push(`${col} > ${max}`);
      return `SELECT COUNT(*) AS metric FROM ${t} WHERE ${conds.join(" OR ") || "1=0"}`;
    }
    case "row_count_min":
      return `SELECT COUNT(*) AS metric FROM ${t}`;
    case "freshness": {
      if (dialect === "bigquery")
        return `SELECT TIMESTAMP_DIFF(CURRENT_TIMESTAMP, MAX(${col}), HOUR) AS metric FROM ${t}`;
      if (dialect === "athena")
        return `SELECT date_diff('hour', MAX(${col}), current_timestamp) AS metric FROM ${t}`;
      return `SELECT DATEDIFF(hour, MAX(${col}), SYSUTCDATETIME()) AS metric FROM ${t}`;
    }
  }
}

export function evaluateQuality(kind: QualityCheckKind, metric: number, config?: Record<string, unknown>) {
  switch (kind) {
    case "not_null":
    case "unique":
    case "accepted_range":
      return { passed: metric === 0, message: metric === 0 ? "No violations" : `${metric} violating rows` };
    case "row_count_min": {
      const min = Number(config?.["min"] ?? 1);
      return { passed: metric >= min, message: `${metric} rows (minimum ${min})` };
    }
    case "freshness": {
      const maxHours = Number(config?.["maxHours"] ?? 24);
      return { passed: metric <= maxHours, message: `${metric}h since latest record (max ${maxHours}h)` };
    }
  }
}
