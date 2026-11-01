import { describe, expect, it } from "vitest";
import { buildArmTemplate, buildCloudFormationTemplate, deploymentName } from "@/lib/deploy/templates";
import type { DeploySpec } from "@/lib/deploy/package";

const spec: DeploySpec = {
  provider: "aws",
  projectName: "Orders 2026",
  region: "us-east-1",
  bucket: "delta-orders",
  prefix: "bronze",
  bronze: { database: "delta_bronze", table: "orders" },
  silver: { database: "delta_silver", table: "orders" },
  gold: { database: "delta_gold", table: "orders_agg" },
  columns: [
    { name: "order_id", type: "string" },
    { name: "amount", type: "float" },
    { name: "ordered_at", type: "timestamp" },
  ],
  steps: [],
  scheduleCron: "0 3 * * *",
  mergeKeys: ["order_id"],
  watermarkColumn: "ordered_at",
  sourceFile: "orders.csv",
};

describe("provider-native deployment templates", () => {
  it("schedules the complete AWS pipeline with synchronous Athena tasks", () => {
    const template = buildCloudFormationTemplate({ ...spec, scheduleCron: "30 8 * * 1,5" }) as { Resources: Record<string, { Properties: { ScheduleExpression?: string; Definition?: { States: Record<string, { Resource: string }> } } }> };
    expect(template.Resources.PipelineSchedule.Properties.ScheduleExpression).toBe("cron(30 8 ? * MON,FRI *)");
    const definition = template.Resources.PipelineStateMachine.Properties.Definition!;
    expect(Object.keys(definition.States)).toHaveLength(spec.steps.length * 2 + 1);
    expect(Object.values(definition.States).every((state) => state.Resource.endsWith(".sync"))).toBe(true);
  });

  it("references existing AWS resources without claiming CloudFormation ownership", () => {
    const template = buildCloudFormationTemplate(spec, { bucket: true, databases: [spec.bronze.database], bronzeTable: true, workgroup: true }) as { Resources: Record<string, unknown>; Outputs: Record<string, { Value: unknown }> };
    expect(template.Resources).not.toHaveProperty("DataLakeBucket");
    expect(template.Resources).not.toHaveProperty("GlueDatabase0");
    expect(template.Resources).not.toHaveProperty("BronzeTable");
    expect(template.Resources).not.toHaveProperty("AthenaWorkgroup");
    expect(template.Outputs.BucketName.Value).toBe(spec.bucket);
  });

  it("names deployments deterministically", () => {
    expect(deploymentName(spec)).toBe("delta-orders-2026");
  });

  it("builds a CloudFormation template with bucket, catalog and workgroup", () => {
    const t = buildCloudFormationTemplate(spec) as {
      Resources: Record<string, { Type: string }>;
    };
    const types = Object.values(t.Resources).map((r) => r.Type);
    expect(types).toContain("AWS::S3::Bucket");
    expect(types).toContain("AWS::Athena::WorkGroup");
    expect(types.filter((x) => x === "AWS::Glue::Database")).toHaveLength(3);
    expect(types).toContain("AWS::Glue::Table");
    expect(JSON.stringify(t)).toMatchSnapshot();
  });

  it("builds an ARM template with storage and the three medallion containers", () => {
    const t = buildArmTemplate({ ...spec, provider: "azure", region: "eastus" }, "deltaorders") as {
      resources: Array<{ type: string; name: string }>;
    };
    expect(t.resources.map((r) => r.type)).toEqual([
      "Microsoft.Storage/storageAccounts",
      "Microsoft.Storage/storageAccounts/blobServices/containers",
      "Microsoft.Storage/storageAccounts/blobServices/containers",
      "Microsoft.Storage/storageAccounts/blobServices/containers",
    ]);
    expect(t.resources.map((r) => r.name)).toEqual([
      "deltaorders",
      "deltaorders/default/delta-orders",
      "deltaorders/default/silver",
      "deltaorders/default/gold",
    ]);
    expect(JSON.stringify(t)).toMatchSnapshot();
  });

  it("adds the Key Vault, Synapse workspace and role assignments when names are given", () => {
    const t = buildArmTemplate(
      { ...spec, provider: "azure", region: "eastus" },
      { storageAccount: "deltaorders", keyVault: "delta-orders-kv", synapseWorkspace: "delta-orders-syn" },
    ) as { resources: Array<{ type: string; name: string }>; outputs: Record<string, unknown> };
    const types = t.resources.map((r) => r.type);
    expect(types).toContain("Microsoft.KeyVault/vaults");
    expect(types).toContain("Microsoft.Synapse/workspaces");
    expect(types).toContain("Microsoft.Synapse/workspaces/firewallRules");
    expect(types.filter((x) => x.includes("roleAssignments"))).toHaveLength(2);
    expect(t.outputs["serverlessSqlEndpoint"]).toEqual({
      type: "string",
      value: "delta-orders-syn-ondemand.sql.azuresynapse.net",
    });
    expect(JSON.stringify(t)).toMatchSnapshot();
  });
});
