import { describe, expect, it } from "vitest";
import { awsFinalizationResource, azureFinalizationLeaseExpired, azureFinalizationResource, decideVerification, gcpFinalizationResource, verificationLabel, VERIFY_WINDOW_MS, type VerifyResource } from "@/lib/deploy/verify";
import { validateDeployFiles, validationSummary } from "@/lib/deploy/validate";
import { checkDeployTarget, checkIssuedTenant, isBlockedTenant, MICROSOFT_HOME_TENANT_ID } from "@/lib/cloud/tenant-pin";

const now = Date.parse("2026-01-01T12:00:00Z");
const healthy = (name: string): VerifyResource => ({ name, type: "storage", state: "healthy" });

describe("deployment verification policy", () => {
  it("keeps Google Cloud resource existence separate from completed BigQuery jobs", () => {
    expect(decideVerification({ startedAt: now, now, providerState: "succeeded", resources: [healthy("bucket"), gcpFinalizationResource("native-finishing")!] })).toMatchObject({ status: "running", verified: false });
    expect(gcpFinalizationResource("gcp-failed")?.state).toBe("failed");
    expect(gcpFinalizationResource("native")).toBeNull();
  });

  it("cannot mistake CloudFormation success for a completed AWS dataset deployment", () => {
    for (const mode of ["cloudformation-provisioning", "cloudformation-finishing", "aws-native-finishing"]) {
      expect(decideVerification({ startedAt: now, now, providerState: "succeeded", resources: [healthy("bucket"), awsFinalizationResource(mode)!] })).toMatchObject({ status: "running", verified: false });
    }
    expect(awsFinalizationResource("aws-failed")?.state).toBe("failed");
    expect(awsFinalizationResource("cloudformation")).toBeNull();
  });

  it("expires the finalization lease independently of status polling", () => {
    expect(azureFinalizationLeaseExpired(new Date(now - 21 * 60_000).toISOString(), now)).toBe(true);
    expect(azureFinalizationLeaseExpired(new Date(now - 60_000).toISOString(), now)).toBe(false);
    expect(azureFinalizationLeaseExpired(undefined, now)).toBe(false);
  });

  it("cannot mistake ARM success for a completed Azure dataset deployment", () => {
    for (const mode of ["arm-provisioning", "arm-finishing"]) {
      const finalization = azureFinalizationResource(mode)!;
      expect(decideVerification({ startedAt: now, now, providerState: "succeeded", resources: [healthy("storage"), finalization] })).toMatchObject({ status: "running", verified: false });
    }
    expect(azureFinalizationResource("arm-failed")?.state).toBe("failed");
    expect(azureFinalizationResource("arm")).toBeNull();
  });

  it("only succeeds when the provider confirms every resource", () => {
    const d = decideVerification({
      startedAt: now - 60_000,
      providerState: "succeeded",
      resources: [healthy("delta1"), healthy("delta2")],
      now,
    });
    expect(d).toMatchObject({ status: "succeeded", verified: true, needsFix: false });
    expect(verificationLabel(d)).toBe("verified in the provider");
  });

  it("keeps verifying while resources are still being created", () => {
    const d = decideVerification({
      startedAt: now - 60_000,
      providerState: "succeeded",
      resources: [healthy("a"), { name: "b", type: "vault", state: "creating" }],
      now,
    });
    expect(d.status).toBe("running");
    expect(d.verified).toBe(false);
    expect(d.pending).toEqual(["b (vault)"]);
  });

  it("does not succeed when the provider reports success but nothing reads back", () => {
    const d = decideVerification({ startedAt: now, providerState: "succeeded", resources: [], now });
    expect(d.status).toBe("running");
  });

  it("fails after the one-hour window with what is still missing", () => {
    const d = decideVerification({
      startedAt: now - VERIFY_WINDOW_MS - 1,
      providerState: "running",
      resources: [{ name: "wk", type: "synapse", state: "missing" }],
      now,
    });
    expect(d).toMatchObject({ status: "failed", needsFix: true, remainingMs: 0 });
    expect(d.reason).toContain("wk (synapse)");
    expect(verificationLabel(d)).toBe("failed — needs a fix");
  });

  it("fails immediately on a provider failure, with the provider's own reason", () => {
    const d = decideVerification({
      startedAt: now,
      providerState: "failed",
      providerError: "QuotaExceeded",
      resources: [],
      now,
    });
    expect(d).toMatchObject({ status: "failed", needsFix: true, reason: "QuotaExceeded" });
  });
});

describe("deployment code validation", () => {
  it("passes clean terraform", () => {
    const report = validateDeployFiles([
      {
        filename: "terraform/main.tf",
        content: 'terraform {\n  required_providers {}\n}\nprovider "azurerm" {\n  features {}\n}\nresource "azurerm_storage_account" "a" {\n  name = "deltaabc"\n}\n',
      },
    ]);
    expect(report.ok).toBe(true);
    expect(validationSummary(report)).toContain("no problems");
  });

  it("catches unbalanced terraform braces", () => {
    const report = validateDeployFiles([
      { filename: "terraform/main.tf", content: 'resource "x" "y" {\n  name = "a"\n' },
    ]);
    expect(report.ok).toBe(false);
  });

  it("catches an ARM template with no resources", () => {
    const report = validateDeployFiles([
      {
        filename: "yaml/azuredeploy.json",
        content: JSON.stringify({ $schema: "https://schema.management.azure.com/x", resources: [] }),
      },
    ]);
    expect(report.ok).toBe(false);
  });

  it("rejects an empty file", () => {
    const report = validateDeployFiles([{ filename: "terraform/main.tf", content: "   " }]);
    expect(report.ok).toBe(false);
  });
});

describe("blocked Microsoft directory", () => {
  const SUB = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  const OK = "11111111-1111-1111-1111-111111111111";

  it("knows the Microsoft home tenant", () => {
    expect(isBlockedTenant(MICROSOFT_HOME_TENANT_ID)).toBe(true);
    expect(isBlockedTenant(MICROSOFT_HOME_TENANT_ID.toUpperCase())).toBe(true);
    expect(isBlockedTenant(OK)).toBe(false);
  });

  it("refuses to deploy into it", () => {
    const res = checkDeployTarget(
      { tenantId: null, subscriptionId: null },
      { tenantId: MICROSOFT_HOME_TENANT_ID, subscriptionId: SUB },
    );
    expect(res.ok).toBe(false);
  });

  it("requires both a tenant and a subscription", () => {
    expect(checkDeployTarget({ tenantId: null, subscriptionId: null }, { tenantId: OK }).ok).toBe(false);
    expect(checkDeployTarget({ tenantId: OK, subscriptionId: SUB }, { tenantId: OK, subscriptionId: SUB }).ok).toBe(true);
  });

  it("rejects a directory that does not match the one it signed in to", () => {
    expect(checkIssuedTenant(OK, OK)?.ok).toBe(true);
    expect(checkIssuedTenant(OK, "22222222-2222-2222-2222-222222222222")?.ok).toBe(false);
    expect(checkIssuedTenant(MICROSOFT_HOME_TENANT_ID, MICROSOFT_HOME_TENANT_ID)?.ok).toBe(false);
  });

});
