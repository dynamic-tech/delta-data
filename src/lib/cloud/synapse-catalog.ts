/**
 * Pure helpers for cataloguing every table and view in a Synapse workspace's
 * serverless SQL endpoint: the scan SQL, and mapping result rows to catalog entries
 * with a human-readable source and description.
 */

export type SynapseCatalogRow = {
  db: string;
  sch: string;
  name: string;
  kind: string;
  description?: string | null;
  location?: string | null;
  definition?: string | null;
  cols?: string | null;
};

export type SynapseCatalogEntry = {
  workspace: string;
  database: string;
  schema: string;
  name: string;
  objectType: "table" | "view";
  external: boolean;
  layer: "bronze" | "silver" | "gold";
  source: string;
  description: string;
  descriptionFromAzure: boolean;
  location: string | null;
  columns: Array<{ name: string; type: string }>;
};

export const LIST_DATABASES_SQL =
  "SELECT name FROM sys.databases WHERE name NOT IN ('master','tempdb','model','msdb') ORDER BY name";

const ident = (s: string) => `[${s.replace(/]/g, "]]")}]`;
const lit = (s: string) => `N'${s.replace(/'/g, "''")}'`;

/** One query across every database (serverless SQL supports three-part names). */
export function buildObjectsSql(databases: string[]): string {
  return databases
    .map((d) => {
      const db = ident(d);
      return `SELECT ${lit(d)} AS db, s.name AS sch, o.name AS name, o.type_desc AS kind,
  CAST(ep.value AS nvarchar(2000)) AS description,
  CASE WHEN et.object_id IS NOT NULL THEN CONCAT(ds.location, '/', et.location) END AS location,
  LEFT(m.definition, 1500) AS definition,
  (SELECT STRING_AGG(CONCAT(c.name, ':', t.name), ',') FROM ${db}.sys.columns c
     JOIN ${db}.sys.types t ON t.user_type_id = c.user_type_id WHERE c.object_id = o.object_id) AS cols
FROM ${db}.sys.objects o
JOIN ${db}.sys.schemas s ON s.schema_id = o.schema_id
LEFT JOIN ${db}.sys.external_tables et ON et.object_id = o.object_id
LEFT JOIN ${db}.sys.external_data_sources ds ON ds.data_source_id = et.data_source_id
LEFT JOIN ${db}.sys.sql_modules m ON m.object_id = o.object_id
LEFT JOIN ${db}.sys.extended_properties ep ON ep.major_id = o.object_id AND ep.minor_id = 0 AND ep.name = 'MS_Description'
WHERE o.type IN ('U','V') AND o.is_ms_shipped = 0`;
    })
    .join("\nUNION ALL\n");
}

export function inferLayer(database: string, name: string): SynapseCatalogEntry["layer"] {
  const s = `${database} ${name}`.toLowerCase();
  if (s.includes("gold")) return "gold";
  if (s.includes("silver")) return "silver";
  return "bronze";
}

/** Where a view reads from: an OPENROWSET path, else the objects after FROM/JOIN. */
export function sourceFromDefinition(def: string): string | null {
  const bulk = def.match(/BULK\s+N?'([^']+)'/i);
  if (bulk) return bulk[1]!;
  const refs = Array.from(def.matchAll(/\b(?:FROM|JOIN)\s+((?:\[[^\]]+\]|[A-Za-z_][\w$]*)(?:\.(?:\[[^\]]+\]|[A-Za-z_][\w$]*)){0,2})/gi))
    .map((m) => m[1]!.replace(/[[\]]/g, ""))
    .filter((r) => !/^(sys|INFORMATION_SCHEMA)\./i.test(r));
  const unique = Array.from(new Set(refs));
  return unique.length ? unique.join(", ") : null;
}

function parseCols(cols: string | null | undefined) {
  if (!cols) return [];
  return cols.split(",").map((c) => {
    const i = c.lastIndexOf(":");
    return { name: i > 0 ? c.slice(0, i) : c, type: i > 0 ? c.slice(i + 1) : "unknown" };
  });
}

export function toCatalogEntry(workspace: string, r: SynapseCatalogRow): SynapseCatalogEntry {
  const isView = /VIEW/i.test(r.kind);
  const external = !isView && Boolean(r.location);
  const columns = parseCols(r.cols);
  const source =
    (external ? r.location : null) ??
    (r.definition ? sourceFromDefinition(r.definition) : null) ??
    `Synapse serverless SQL (${workspace})`;
  const azureDesc = r.description?.trim() || null;
  const kindLabel = isView ? "View" : external ? "External table" : "Table";
  const description =
    azureDesc ??
    `${kindLabel} in ${r.db}.${r.sch} with ${columns.length} column${columns.length === 1 ? "" : "s"}, reading from ${source}.`;
  return {
    workspace,
    database: r.db,
    schema: r.sch,
    name: r.name,
    objectType: isView ? "view" : "table",
    external,
    layer: inferLayer(r.db, r.name),
    source,
    description,
    descriptionFromAzure: Boolean(azureDesc),
    location: r.location ?? null,
    columns,
  };
}
