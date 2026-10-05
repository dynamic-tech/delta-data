import { describe, expect, it } from "vitest";
import { buildDeploymentPackage, type DeploySpec } from "@/lib/deploy/package";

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
