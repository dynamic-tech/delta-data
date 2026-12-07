import { afterEach, describe, expect, it, vi } from "vitest";
import { assertResourceNames, candidateNames, CLOUD_RESOURCE_FIELDS, NAME_RULES, resourceStem, validateName } from "@/lib/cloud/naming";
import { sanitizeBucket } from "@/lib/cloud/types";
import { buildDeploymentPackage, type DeploySpec } from "@/lib/deploy/package";
import { assertDeployResourceNames } from "@/lib/deploy/resource-names";
import { buildArmTemplate, buildCloudFormationTemplate, deploymentName } from "@/lib/deploy/templates";
import { defaultSynapseWorkspace } from "@/lib/cloud/synapse-defs";
import { preflightConnection } from "@/lib/cloud/preflight.server";
import { runAwsLoad } from "@/lib/cloud/aws.server";
import { runGcpLoad } from "@/lib/cloud/gcp.server";
import { runAzureLoad } from "@/lib/cloud/azure.server";

const spec = (provider: DeploySpec["provider"]): DeploySpec => ({
  provider, projectName: "Orders-year-end", region: provider === "azure" ? "eastus" : "us-east-1",
  bucket: "orderslake", prefix: "year-end/raw", sourceFile: "year-end.csv", gcpProjectId: "existing-project-id",
  bronze: { database: "delta_bronze", table: "orders" }, columns: [{ name: "id", type: "integer" }],
  steps: [{ id: "silver", name: "Year-end clean up", layer: "silver", target: { database: "delta_silver", table: "orders" }, sql: "SELECT 1" }], scheduleCron: "0 6 * * *",
});

afterEach(() => vi.unstubAllGlobals());

describe("hyphen-free cloud resource names", () => {
  for (const kind of Object.keys(NAME_RULES) as Array<keyof typeof NAME_RULES>) {
    it(`rejects hyphens and generates hyphen-free unique ${kind} names`, () => {
      expect(validateName(kind, "orders-lake").ok).toBe(false);
      const names = candidateNames(kind, "Orders-year-end", "workspace-1", 5);
      expect(names).toHaveLength(5);
      expect(new Set(names).size).toBe(5);
      for (const name of names) {
        expect(name).not.toContain("-");
        expect(validateName(kind, name).ok).toBe(true);
      }
      expect(names).toEqual(candidateNames(kind, "Orders-year-end", "workspace-1", 5));
      expect(names).not.toEqual(candidateNames(kind, "Orders-year-end", "workspace-2", 5));
    });
  }

  it("keeps generated bucket fallbacks free of hyphens", () => {
    expect(sanitizeBucket("year-end lake")).toBe("yearendlake");
    expect(sanitizeBucket("", "delta-data")).toBe("deltadata");
    expect(resourceStem("Orders-year-end")).toBe("ordersyearend");
  });

  for (const provider of ["azure", "aws", "gcp"] as const) {
    it(`${provider} rejects hyphenated resource fields without changing saved names`, () => {
      for (const field of CLOUD_RESOURCE_FIELDS) {
        const values = { [field]: "orders-lake" };
        expect(() => assertResourceNames(values, CLOUD_RESOURCE_FIELDS)).toThrow("cannot contain hyphens");
        expect(values[field]).toBe("orders-lake");
      }
      for (const format of ["terraform", "yaml", "both"] as const) {
        expect(() => buildDeploymentPackage({ ...spec(provider), bucket: "orders-lake" }, format)).toThrow("cannot contain hyphens");
      }
      expect(() => assertDeployResourceNames({ ...spec(provider), bronze: { database: "year-end", table: "orders" } })).toThrow("cannot contain hyphens");
      expect(() => assertDeployResourceNames({ ...spec(provider), steps: [{ id: "silver", name: "Clean", layer: "silver", sql: "SELECT 1", target: { database: "silver", table: "year-end" } }] })).toThrow("cannot contain hyphens");
    });

    it(`${provider} rejects invalid names before any preflight or load request`, async () => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(preflightConnection({ provider, credentials: {}, target: { bucket: "orders-lake" } })).rejects.toThrow("cannot contain hyphens");
      const input = { credentials: {}, target: { bucket: "orders-lake" }, file: { name: "orders.csv", bytes: new TextEncoder().encode("id\n1\n"), contentType: "text/csv" }, columns: [{ name: "id", type: "integer" as const }], log: vi.fn() };
      const load = provider === "aws" ? runAwsLoad : provider === "gcp" ? runGcpLoad : runAzureLoad;
      await expect(load(input)).rejects.toThrow("cannot contain hyphens");
      expect(fetch).not.toHaveBeenCalled();
    });
  }

  it("does not reject or rewrite provider IDs, regions, paths, or dataset filenames", () => {
    const values = { tenantId: "00000000-0000-0000-0000-000000000000", projectId: "existing-project-id", region: "us-east-1", prefix: "year-end/raw", sourceFile: "year-end.csv", bucket: "orderslake" };
    expect(() => assertResourceNames(values, CLOUD_RESOURCE_FIELDS)).not.toThrow();
    expect(() => assertDeployResourceNames(spec("gcp"))).not.toThrow();
    expect(values.projectId).toBe("existing-project-id");
  });

  it("generates named AWS roles, policies, workgroups, schedules and stacks without hyphens", () => {
    const input = spec("aws");
    expect(deploymentName(input)).toBe("deltaordersyearend");
    const template = buildCloudFormationTemplate(input) as { Resources: Record<string, { Properties?: Record<string, unknown> }> };
    const names: string[] = [];
    for (const resource of Object.values(template.Resources)) {
      for (const key of ["Name", "BucketName", "RoleName", "StateMachineName"]) {
        const value = resource.Properties?.[key];
        if (typeof value === "string") names.push(value);
      }
      const policies = resource.Properties?.["Policies"] as Array<{ PolicyName: string }> | undefined;
      for (const policy of policies ?? []) names.push(policy.PolicyName);
    }
    expect(names).toEqual(expect.arrayContaining(["orderslake", "deltaordersyearendwg", "deltaordersyearendpipelinerole", "deltaordersyearendschedulerrole", "deltaordersyearendpipeline", "deltaordersyearendschedule", "athenapipeline", "startpipeline"]));
    expect(names.every((name) => !name.includes("-"))).toBe(true);
  });

  it("uses hyphen-free Azure workspace defaults and rejects explicit invalid Azure names", () => {
    expect(defaultSynapseWorkspace(spec("azure"))).toBe("ordersyearendsyn");
    for (const field of ["azureAccount", "azureResourceGroup", "azureKeyVault", "azureSynapseWorkspace"]) {
      expect(() => assertDeployResourceNames({ ...spec("azure"), [field]: "orders-lake" })).toThrow("cannot contain hyphens");
    }
    expect(() => buildArmTemplate(spec("azure"), { storageAccount: "orderslake", keyVault: "orders-vault" })).toThrow("cannot contain hyphens");
  });

  it("keeps derived IAM resource names inside AWS's 64-character limit", () => {
    const name = deploymentName({ ...spec("aws"), projectName: "a".repeat(200) });
    expect(`${name}schedulerpolicy`.length).toBeLessThanOrEqual(64);
    expect(name).not.toContain("-");
  });

  it("uses named IAM deployment permission for explicitly named AWS roles", () => {
    const script = buildDeploymentPackage(spec("aws"), "yaml").find((file) => file.filename === "deploy.sh")?.content;
    expect(script).toContain("--capabilities CAPABILITY_NAMED_IAM");
  });
});