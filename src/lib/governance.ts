export type CatalogRow = {
  id: string;
  provider: string;
  layer: string;
  database_name: string;
  table_name: string;
  size_bytes: number | null;
  row_count: number | null;
  last_loaded_at: string | null;
};

export type CostRow = { provider: string; category: string; amount_usd: number | string; occurred_at: string };

export type Optimization = {
  title: string;
  impact: "high" | "medium" | "low";
  detail: string;
  action: string;
};

const GB = 1024 ** 3;

/** Deterministic, explainable cost/governance recommendations from real catalog + cost data. */
export function buildOptimizations(objects: CatalogRow[], costs: CostRow[]): Optimization[] {
  const out: Optimization[] = [];
  const now = Date.now();

  const totalBytes = objects.reduce((a, o) => a + (o.size_bytes ?? 0), 0);
  const bronze = objects.filter((o) => o.layer === "bronze");
  const gold = objects.filter((o) => o.layer === "gold");
  const queryCost = costs
    .filter((c) => c.category === "query")
    .reduce((a, c) => a + Number(c.amount_usd), 0);
  const storageCost = costs
    .filter((c) => c.category === "storage")
    .reduce((a, c) => a + Number(c.amount_usd), 0);

  const stale = objects.filter(
    (o) => o.last_loaded_at && now - new Date(o.last_loaded_at).getTime() > 30 * 24 * 3600 * 1000,
  );
  if (stale.length) {
    out.push({
      title: `Move ${stale.length} cold object(s) to infrequent-access storage`,
      impact: "medium",
      detail: `${stale.map((s) => `${s.database_name}.${s.table_name}`).join(", ")} have not been loaded in over 30 days.`,
      action: "Apply a lifecycle rule at 30 days (S3 Standard-IA / GCS Nearline / Azure Cool) and 90 days to archive.",
    });
  }

  const bigBronze = bronze.filter((o) => (o.size_bytes ?? 0) > 5 * GB);
  if (bigBronze.length) {
    out.push({
      title: "Convert large bronze files to Parquet and partition them",
      impact: "high",
      detail: `${bigBronze.length} bronze object(s) exceed 5 GB as row-oriented files. Columnar storage typically cuts scan bytes by 70-90%.`,
      action: "Write bronze as Parquet with ZSTD and partition by ingest date; keep the original raw file immutable.",
    });
  }

  if (queryCost > storageCost * 3 && queryCost > 0) {
    out.push({
      title: "Scan cost dominates storage cost",
      impact: "high",
      detail: `Query spend ($${queryCost.toFixed(2)}) is more than 3x storage spend ($${storageCost.toFixed(2)}).`,
      action:
        "Materialise the hot gold aggregates, add partition filters to dashboards, and consider capacity/slot pricing over on-demand scans.",
    });
  }

  if (bronze.length > 0 && gold.length === 0) {
    out.push({
      title: "No gold layer yet",
      impact: "medium",
      detail: "Consumers are querying raw or silver tables directly, which repeats the same scans on every dashboard load.",
      action: "Generate a gold aggregate pipeline at the reporting grain and point BI tools at it.",
    });
  }

  const providers = new Set(objects.map((o) => o.provider));
  if (providers.size > 1) {
    out.push({
      title: "Data is split across multiple clouds",
      impact: "medium",
      detail: `Objects live in ${[...providers].join(", ")}. Cross-cloud reads incur egress at $0.09-0.12/GB.`,
      action: "Co-locate the analytical layer in one cloud, or replicate only gold tables across clouds.",
    });
  }

  if (totalBytes > 0 && objects.every((o) => !o.row_count)) {
    out.push({
      title: "Row counts are missing from the catalog",
      impact: "low",
      detail: "Without row counts, freshness and volume anomaly detection cannot run.",
      action: "Enable row-count quality checks on silver tables so each run records volume.",
    });
  }

  return out;
}

export function formatUsd(n: number) {
  return `$${n.toFixed(n < 10 ? 4 : 2)}`;
}

export function formatBytes(n: number | null | undefined) {
  if (!n) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 && i > 0 ? 1 : 0)} ${units[i]}`;
}
