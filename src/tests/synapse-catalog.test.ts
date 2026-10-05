import { describe, expect, it } from "vitest";
import { buildObjectsSql, sourceFromDefinition, toCatalogEntry } from "@/lib/cloud/synapse-catalog";

describe("synapse catalog", () => {
  it("unions every database with three-part names", () => {
    const sql = buildObjectsSql(["delta_silver", "o]dd"]);
    expect(sql).toContain("[delta_silver].sys.objects");
    expect(sql).toContain("[o]]dd].sys.objects");
    expect(sql.match(/UNION ALL/g)?.length).toBe(1);
  });
  it("finds view sources", () => {
    expect(sourceFromDefinition("SELECT * FROM OPENROWSET(BULK 'https://x/y/*.parquet', FORMAT='PARQUET') r")).toBe("https://x/y/*.parquet");
    expect(sourceFromDefinition("CREATE VIEW v AS SELECT a FROM [delta_silver].[dbo].[orders] o JOIN dbo.c ON 1=1")).toBe("delta_silver.dbo.orders, dbo.c");
  });
  it("prefers the Azure description and falls back to a generated one", () => {
    const ext = toCatalogEntry("ws", { db: "delta_bronze", sch: "dbo", name: "orders", kind: "USER_TABLE", location: "abfss://b/orders/", cols: "id:bigint,amt:float" });
    expect(ext).toMatchObject({ external: true, layer: "bronze", source: "abfss://b/orders/", descriptionFromAzure: false });
    expect(ext.description).toContain("2 columns");
    const v = toCatalogEntry("ws", { db: "gold", sch: "dbo", name: "v", kind: "VIEW", description: "Daily revenue" });
    expect(v).toMatchObject({ objectType: "view", layer: "gold", description: "Daily revenue" });
  });
});
