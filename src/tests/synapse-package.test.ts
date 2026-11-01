import { describe, expect, it } from "vitest";
import { buildDeploymentPackage, type DeploySpec } from "@/lib/deploy/package";
import { linkedServiceDef, pipelineDef, synapseScriptsFor, triggerDef } from "@/lib/cloud/synapse-defs";
import { buildAppendSql, buildGoldSql, buildMergeSql, buildSilverSql, serverlessSqlForStep } from "@/lib/pipelines/sql";

const spec: DeploySpec = {
  provider: "azure",
  projectName: "Orders",
  region: "eastus",
  bucket: "bronze",
  prefix: "bronze",
  bronze: { database: "delta_bronze", table: "orders" },
  silver: { database: "delta_silver", table: "orders" },
  columns: [{ name: "id", type: "integer" }] as DeploySpec["columns"],
  steps: [{ id: "s1", layer: "silver", name: "silver", target: { database: "delta_silver", table: "orders" }, sql: "SELECT 1" }],
  scheduleCron: "0 2 * * *",
};

describe("azure synapse package", () => {
  it("rejects schedules that would otherwise be silently changed", () => {
    expect(triggerDef("schedule", "orders", "0 6 * * 1,5").properties.typeProperties.recurrence.schedule).toMatchObject({ minutes: [0], hours: [6], weekDays: ["Monday", "Friday"] });
    for (const cron of ["*/15 * * * *", "0 6 1 * *", "0 6 * 1 *", "60 25 * * *"]) expect(() => triggerDef("schedule", "orders", cron)).toThrow("cannot be represented");
  });

  it("upgrades only the app's legacy SELECT INTO wrapper without losing its query", () => {
    const legacy = "IF OBJECT_ID('delta_silver.dbo.orders', 'U') IS NOT NULL DROP TABLE [delta_silver].[dbo].[orders];\nSELECT * INTO [delta_silver].[dbo].[orders] FROM (\nWITH typed AS (SELECT * FROM [delta_bronze].[dbo].[orders])\nSELECT * FROM typed WHERE status = 'active'\n) AS s;";
    const upgraded = serverlessSqlForStep(legacy, spec.silver!);
    expect(upgraded).toContain("CREATE VIEW [dbo].[orders] AS\nWITH typed AS");
    expect(upgraded).toContain("WHERE status = ''active''");
    expect(upgraded).not.toContain("SELECT * INTO");
    expect(serverlessSqlForStep("SELECT * FROM custom_view", spec.silver!)).toBe("SELECT * FROM custom_view");
    const scripts = synapseScriptsFor({ ...spec, steps: [{ ...spec.steps[0], sql: legacy }] });
    expect(scripts[1].sql).toBe(upgraded);
  });

  it("bootstraps the lake-backed bronze view before transformations", () => {
    const scripts = synapseScriptsFor({ ...spec, azureAccount: "orderslake", bucket: "uploads", prefix: "bronze/raw", sourceFile: "orders 2026.csv" });
    expect(scripts[0].name).toBe("bootstrap_bronze");
    expect(scripts[0].sql).toContain("CREATE DATABASE [delta_bronze]");
    expect(scripts[0].sql).toContain("CREATE DATABASE [delta_silver]");
    expect(scripts[0].sql).toContain("https://orderslake.blob.core.windows.net/uploads");
    expect(scripts[0].sql).toContain("bronze/raw/orders/orders%202026.csv");
    expect(scripts[0].sql).toContain("[id] VARCHAR(8000) 1");
    expect(scripts[0].sql).toContain("Managed Identity");
    expect(scripts[1].sql).toBe(spec.steps[0].sql);
    expect(scripts[2].sql).toContain("SELECT TOP (1) * FROM [delta_bronze].[dbo].[orders]");
    const activities = pipelineDef("orders", scripts).properties.activities;
    expect(activities[0].typeProperties.scripts[0].type).toBe("NonQuery");
    expect(activities[2].typeProperties.scripts[0].type).toBe("Query");
    expect(activities[1].dependsOn?.[0].activity).toBe(activities[0].name);
    expect(() => synapseScriptsFor({ ...spec, sourceFile: "orders.xlsx" })).toThrow("requires CSV");
  });

  it("keeps truncated activity names unique", () => {
    const name = "same_name_".repeat(10);
    const activities = pipelineDef("orders", [{ name, sql: "SELECT 1" }, { name, sql: "SELECT 2" }]).properties.activities;
    expect(activities[0].name).not.toBe(activities[1].name);
  });

  it("generates repeatable serverless views, including CTE deduplication", () => {
    const silver = buildSilverSql({ dialect: "synapse", source: spec.bronze, target: spec.silver!, columns: spec.columns, dedupeKeys: ["id"] });
    const gold = buildGoldSql({ dialect: "synapse", source: spec.silver!, target: { database: "delta_gold", table: "orders_agg" }, dimensions: [], measures: [{ column: "id", agg: "count" }] });
    for (const sql of [silver, gold]) {
      expect(sql).toContain("CREATE VIEW [dbo].");
      expect(sql).toContain("DROP VIEW");
      expect(sql).not.toContain("SELECT * INTO");
      expect(sql).not.toContain("DROP TABLE");
    }
    expect(silver).toContain("AS\nWITH typed AS");
    expect(silver).toContain("USE [delta_silver]");
  });

  it("rejects unsupported serverless incremental writes", () => {
    const opts = { dialect: "synapse" as const, source: spec.bronze, target: spec.silver!, columns: spec.columns, mergeKeys: ["id"] };
    expect(() => buildMergeSql(opts)).toThrow("does not support MERGE");
    expect(() => buildAppendSql(opts)).toThrow("does not support INSERT");
  });

  it("configures managed identity inside the SQL connector type properties", () => {
    const linkedService = linkedServiceDef("orders-syn", "orders");
    expect(linkedService.properties.typeProperties).toMatchObject({
      server: "orders-syn-ondemand.sql.azuresynapse.net",
      database: "orders",
      authenticationType: "SystemAssignedManagedIdentity",
      trustServerCertificate: false,
    });
    expect(linkedService.properties).not.toHaveProperty("authenticationType");
  });

  it("ships Synapse pipeline JSON and publishes it from Terraform and YAML", () => {
    const files = buildDeploymentPackage(spec, "both");
    const byName = Object.fromEntries(files.map((f) => [f.filename, f.content]));
    const pipeline = JSON.parse(byName["synapse/pipeline.json"]!);
    expect(pipeline.properties.activities[0].type).toBe("Script");
    expect(byName["synapse/trigger.json"]).toContain("ScheduleTrigger");
    expect(byName["terraform/main.tf"]).toContain("az synapse pipeline create");
    expect(byName["terraform/main.tf"]).not.toContain("azurerm_data_factory");
    expect(byName[".github/workflows/deploy.yml"]).toContain("az synapse pipeline create");
    expect(byName["yaml/azuredeploy.yaml"]).toContain("Microsoft.Synapse/workspaces");
  });
});
