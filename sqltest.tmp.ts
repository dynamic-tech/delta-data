import { buildSilverSql, buildGoldSql, buildMergeSql, buildQualitySql, evaluateQuality, dialectForProvider } from "@/lib/pipelines/sql";
import { isValidCron, nextCronDate, describeCron } from "@/lib/pipelines/cron";
import { buildOptimizations, formatUsd } from "@/lib/governance";

const cols = [
  { name: "order_id", type: "string" }, { name: "order_date", type: "date" },
  { name: "region", type: "string" }, { name: "amount", type: "double" },
];
for (const p of ["gcp", "aws", "azure"]) {
  const d = dialectForProvider(p);
  console.log(`\n===== ${p} (${d}) SILVER =====`);
  console.log(buildSilverSql({ dialect: d, source: { database: "bronze", table: "orders_raw" }, target: { database: "silver", table: "orders" }, columns: cols, dedupeKeys: ["order_id"], orderBy: "order_date" }));
  console.log(`===== ${p} GOLD =====`);
  console.log(buildGoldSql({ dialect: d, source: { database: "silver", table: "orders" }, target: { database: "gold", table: "orders_agg" }, dimensions: ["region"], measures: [{ column: "amount", agg: "sum" }] }));
}
console.log("\n===== MERGE (bq) =====");
console.log(buildMergeSql({ dialect: "bigquery", source: { database: "silver", table: "orders" }, target: { database: "gold", table: "orders_hist" }, columns: cols, mergeKeys: ["order_id"], watermarkColumn: "order_date", watermarkValue: "2026-01-01" }));
console.log("\n===== QUALITY =====");
for (const k of ["not_null", "unique", "accepted_range", "row_count_min", "freshness"] as const) {
  console.log(k, "->", buildQualitySql({ dialect: "bigquery", target: { database: "gold", table: "orders_agg" }, kind: k, columnName: "amount", config: { min: 0, max: 1e6, maxAgeHours: 24 } }).replace(/\s+/g, " ").slice(0, 160));
}
console.log("eval not_null 0 ->", evaluateQuality("not_null", 0));
console.log("eval not_null 5 ->", evaluateQuality("not_null", 5));
console.log("eval range 12 (max 10) ->", evaluateQuality("accepted_range", 12, { min: 0, max: 10 }));
console.log("\ncron valid:", isValidCron("0 2 * * *"), isValidCron("bogus"));
console.log("next:", nextCronDate("0 2 * * *", new Date("2026-08-16T22:00:00Z")).toISOString());
console.log("next 15min:", nextCronDate("*/15 * * * *", new Date("2026-08-16T22:07:00Z")).toISOString());
console.log("describe:", describeCron("0 2 * * *"), "|", describeCron("*/15 * * * *"));
const objs = [
  { id: "1", provider: "gcp", layer: "bronze", database_name: "bronze", table_name: "orders_raw", location: "gs://b/x.csv", size_bytes: 900 * 1024 ** 3, row_count: 5e8, format: "csv", created_at: new Date().toISOString(), last_loaded_at: null, columns: [] },
  { id: "2", provider: "aws", layer: "gold", database_name: "gold", table_name: "agg", location: "s3://b/y", size_bytes: 10 ** 9, row_count: 100, format: "parquet", created_at: new Date().toISOString(), last_loaded_at: null, columns: [] },
] as never;
const costs = [{ provider: "gcp", category: "query", amount_usd: 320, occurred_at: new Date().toISOString() }] as never;
console.log("\nOptimizations:", JSON.stringify(buildOptimizations(objs, costs), null, 1).slice(0, 1200));
console.log("usd:", formatUsd(1234.5));
