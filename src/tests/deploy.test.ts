import { describe, expect, it } from "vitest";
import { buildCliScript, buildDeploymentPackage, buildTerraformProject, type DeploySpec } from "@/lib/deploy/package";
import { buildArmTemplate } from "@/lib/deploy/templates";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const spec = (provider: DeploySpec["provider"]): DeploySpec => ({
  provider,
  projectName: "Orders medallion",
  region: provider === "gcp" ? "us" : provider === "azure" ? "eastus" : "us-east-1",
  bucket: "deltaorders",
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
  azureResourceGroup: "deltaordersrg",
});

const providers: DeploySpec["provider"][] = ["aws", "gcp", "azure"];

describe("deployment package", () => {
  it.runIf(Boolean(process.env.TERRAFORM_BIN))("parses generated AWS and Google projects with Terraform", () => {
    const directory = mkdtempSync(join(tmpdir(), "delta-terraform-test-"));
    try {
      for (const provider of ["aws", "gcp"] as const) {
        const project = join(directory, provider);
        for (const file of buildTerraformProject(spec(provider))) {
          const target = join(project, file.filename);
          mkdirSync(dirname(target), { recursive: true });
          writeFileSync(target, file.content);
        }
        execFileSync(process.env.TERRAFORM_BIN!, ["fmt", "-write=false", project], { stdio: "pipe" });
        if (process.env.TERRAFORM_VALIDATE === "1") {
          execFileSync(process.env.TERRAFORM_BIN!, ["init", "-backend=false", "-input=false", "-no-color"], { cwd: project, stdio: "pipe" });
          execFileSync(process.env.TERRAFORM_BIN!, ["validate", "-no-color"], { cwd: project, stdio: "pipe" });
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 180_000);

  it("bundles runnable CLI dependencies and waits for Athena completion", () => {
    for (const provider of ["aws", "gcp"] as const) execFileSync("bash", ["-n"], { input: buildCliScript(spec(provider)) });
    const aws = buildDeploymentPackage(spec("aws"), "yaml");
    expect(aws.map((file) => file.filename)).toEqual(expect.arrayContaining(["deploy.sh", "bronze-table.json", "aws-schedule.json", "sql/silver_orders.sql"]));
    const script = aws.find((file) => file.filename === "deploy.sh")!.content;
    expect(script).toContain("get-query-execution");
    expect(script).toContain("stop-query-execution");
    expect(script).not.toContain("|| true");
    expect(buildCliScript(spec("gcp"))).toContain("--location=\"$REGION\" load");
    expect(buildCliScript(spec("gcp"))).toContain("--data-binary @gcp-schedule.json");
    expect(buildCliScript(spec("gcp"))).not.toContain("|| true");
    for (const provider of ["aws", "gcp"] as const) {
      const workflow = buildDeploymentPackage(spec(provider), "yaml").find((file) => file.filename === ".github/workflows/deploy.yml")!.content;
      expect(workflow).toContain("bash deploy.sh");
      expect(workflow).toContain("SOURCE_URI");
      expect(workflow).not.toContain("|| true");
    }
  });

  it("runs complete schedules and orders BigQuery jobs after a real bronze load", () => {
    const aws = buildTerraformProject(spec("aws"));
    const mainAws = aws.find((file) => file.filename === "main.tf")!.content;
    expect(mainAws).toContain("arn      = aws_sfn_state_machine.pipeline.arn");
    expect(mainAws).not.toContain("aws-sdk:athena:startQueryExecution");
    expect(mainAws).toContain('resource "terraform_data" "initial_pipeline"');
    expect(mainAws).toContain('resource "aws_s3_object" "source"');
    expect(aws.find((file) => file.filename === "state-machine.json")!.content).toContain("athena:startQueryExecution.sync");
    const gcp = buildTerraformProject(spec("gcp"));
    const mainGcp = gcp.find((file) => file.filename === "main.tf")!.content;
    expect(mainGcp).toContain('resource "google_bigquery_job" "bronze_load"');
    expect(mainGcp).toContain("depends_on = [google_bigquery_job.silver");
    expect(mainGcp).not.toContain("external_data_configuration");
    expect(mainGcp).not.toContain("timestamp()");
    expect(mainGcp).toContain('resource "terraform_data" "job_revision"');
    expect(mainGcp).toContain('job_id   = "ordersmedalliongold${replace(terraform_data.job_revision.id, "-", "")}"');
    expect(mainGcp).toContain('schedule               = "every day 06:00"');
    expect(gcp.find((file) => file.filename === "sql/pipeline.sql")!.content).toContain("delta_gold.orders_agg");
  });

  it("orders Synapse after its filesystem and emits whole ARM role-name expressions", () => {
    const template = buildArmTemplate(spec("azure"), { storageAccount: "deltaorders", keyVault: "deltaorderskv", synapseWorkspace: "deltaorderssyn" });
    const resources = template.resources as Array<{ type: string; name: string; scope?: string; dependsOn?: string[]; properties: Record<string, unknown> }>;
    const workspace = resources.find((resource) => resource.type === "Microsoft.Synapse/workspaces")!;
    expect(workspace.properties.sqlAdministratorLoginPassword).toBe("[parameters('sqlAdministratorLoginPassword')]");
    expect(template.parameters).toHaveProperty("sqlAdministratorLoginPassword.type", "securestring");
    expect(resources.find((resource) => resource.type === "Microsoft.Synapse/workspaces/administrators")!.properties.sid).toContain("identity.principalId");
    expect(workspace.dependsOn).toContain("[resourceId('Microsoft.Storage/storageAccounts/blobServices/containers', 'deltaorders', 'default', 'deltaorders')]");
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
