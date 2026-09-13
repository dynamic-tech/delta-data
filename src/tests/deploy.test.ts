import { describe, expect, it } from "vitest";
import { buildCliScript, buildDeploymentPackage, buildTerraformProject, type DeploySpec } from "@/lib/deploy/package";

const spec = (provider: DeploySpec["provider"]): DeploySpec => ({
  provider,
  projectName: "Orders medallion",
  region: provider === "gcp" ? "us" : provider === "azure" ? "eastus" : "us-east-1",
  bucket: "delta-orders",
  prefix: "bronze",
  bronze: { database: "delta_bronze", table: "orders" },
  silver: { database: "delta_silver", table: "orders" },
  gold: { database: "delta_gold", table: "orders_agg" },
  columns: [
    { name: "order_id", type: "string" },
    { name: "amount", type: "float" },
    { name: "quantity", type: "integer" },
    { name: "is_paid", type: "boolean" },
    { name: "ordered_at", type: "timestamp" },
  ],
  steps: [
    {
      id: "silver",
      layer: "silver",
      name: "Silver — typed, trimmed",
      target: { database: "delta_silver", table: "orders" },
      sql: "CREATE TABLE delta_silver.orders AS SELECT * FROM delta_bronze.orders",
    },
    {
      id: "gold",
      layer: "gold",
      name: "Gold — business aggregate",
      target: { database: "delta_gold", table: "orders_agg" },
      sql: "CREATE TABLE delta_gold.orders_agg AS SELECT 1",
    },
  ],
  scheduleCron: "0 6 * * *",
  mergeKeys: ["order_id"],
  watermarkColumn: "ordered_at",
  sourceFile: "orders.csv",
  gcpProjectId: "delta-demo",
  azureAccount: "deltaorders",
  azureResourceGroup: "delta-orders-rg",
});

const providers: DeploySpec["provider"][] = ["aws", "gcp", "azure"];

describe("deployment package", () => {
  for (const p of providers) {
    it(`generates a complete Terraform project for ${p}`, () => {
      const files = buildTerraformProject(spec(p));
      const names = files.map((f) => f.filename);
      expect(names).toContain("main.tf");
      expect(names).toContain("variables.tf");
      expect(names).toContain("outputs.tf");
      expect(names).toContain("versions.tf");
      expect(names).toContain("sql/silver_orders.sql");
      expect(names).toContain("sql/gold_orders_agg.sql");
      for (const f of files) expect(f.content.length).toBeGreaterThan(10);
      expect(files.map((f) => `--- ${f.filename}\n${f.content}`).join("\n")).toMatchSnapshot();
    });

    it(`generates a runnable CLI script for ${p}`, () => {
      const script = buildCliScript(spec(p));
      expect(script.startsWith("#!/usr/bin/env bash")).toBe(true);
      expect(script).toContain(p === "aws" ? "aws s3" : p === "gcp" ? "gcloud storage" : "az storage");
      expect(script).toContain("orders");
      expect(script).toMatchSnapshot();
    });

    it(`bundles README + terraform + deploy.sh for ${p}`, () => {
      const names = buildDeploymentPackage(spec(p)).map((f) => f.filename);
      expect(names[0]).toBe("README.md");
      expect(names).toContain("terraform/main.tf");
      expect(names).toContain("deploy.sh");
    });
  }

  it("omits schedule resources when no cron is set", () => {
    const s = { ...spec("aws"), scheduleCron: null };
    const main = buildTerraformProject(s).find((f) => f.filename === "main.tf")!.content;
    expect(main).not.toContain("aws_scheduler_schedule");
    expect(buildCliScript(s)).not.toContain("create-schedule");
  });
});
