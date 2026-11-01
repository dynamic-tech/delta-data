import { describe, expect, it } from "vitest";
import { buildCliScript, buildDeploymentPackage, buildTerraformProject, type DeploySpec } from "@/lib/deploy/package";
import { buildArmTemplate } from "@/lib/deploy/templates";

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
  it("orders Synapse after its filesystem and emits whole ARM role-name expressions", () => {
    const template = buildArmTemplate(spec("azure"), { storageAccount: "deltaorders", keyVault: "delta-orders-kv", synapseWorkspace: "delta-orders-syn" });
    const resources = template.resources as Array<{ type: string; name: string; scope?: string; dependsOn?: string[]; properties: Record<string, unknown> }>;
    const workspace = resources.find((resource) => resource.type === "Microsoft.Synapse/workspaces")!;
    expect(workspace.properties.sqlAdministratorLoginPassword).toBe("[parameters('sqlAdministratorLoginPassword')]");
    expect(template.parameters).toHaveProperty("sqlAdministratorLoginPassword.type", "securestring");
    expect(resources.find((resource) => resource.type === "Microsoft.Synapse/workspaces/administrators")!.properties.sid).toContain("identity.principalId");
    expect(workspace.dependsOn).toContain("[resourceId('Microsoft.Storage/storageAccounts/blobServices/containers', 'deltaorders', 'default', 'delta-orders')]");
    const roles = resources.filter((resource) => resource.type.endsWith("roleAssignments"));
    expect(roles).toHaveLength(2);
    for (const role of roles) {
      expect(role.type).toBe("Microsoft.Authorization/roleAssignments");
      expect(role.name).toMatch(/^\[guid\(/);
      expect(role.scope).toMatch(/^\[resourceId\(/);
      expect(role.name).not.toContain("/[guid(");
      expect(role.properties.principalType).toBe("ServicePrincipal");
    }
    expect(resources.find((resource) => resource.type === "Microsoft.KeyVault/vaults")!.properties.accessPolicies).toEqual([]);
  });

  it("uses the container independently of the object prefix without duplicate Terraform ownership", () => {
    const azure = { ...spec("azure"), bucket: "uploads", prefix: "bronze/raw" };
    const template = buildArmTemplate(azure, "deltaorders");
    const resources = template.resources as Array<{ name: string }>;
    expect(resources.some((resource) => resource.name === "deltaorders/default/uploads")).toBe(true);
    expect(resources.some((resource) => resource.name.includes("bronze/raw"))).toBe(false);
    const main = buildTerraformProject(azure).find((file) => file.filename === "main.tf")!.content;
    expect(main).toContain('resource "azurerm_storage_data_lake_gen2_filesystem" "fs"');
    expect(main).not.toContain('resource "azurerm_storage_container" "lake"');
    expect(main).toContain("name               = var.bucket_name");
    expect(main).not.toContain("principal_type");
    expect(main).toContain('resource "azurerm_synapse_workspace_aad_admin" "pipeline"');
  });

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
