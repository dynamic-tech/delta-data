import { describe, expect, it } from "vitest";
import {
  CREDENTIAL_SPECS,
  assessCredentials,
  requiredKeys,
} from "@/lib/cloud/credential-spec";

function cap(provider: "aws" | "gcp" | "azure", values: Record<string, string>, c: "load" | "deploy") {
  return assessCredentials(provider, values).capabilities.find((x) => x.capability === c)!;
}

const SA = JSON.stringify({
  client_email: "delta@proj.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
  project_id: "proj",
});

describe("provider credential specs", () => {
  it("matches what the server-side loaders actually read", () => {
    expect(requiredKeys("aws", "load").sort()).toEqual(["accessKeyId", "region", "secretAccessKey"]);
    expect(requiredKeys("gcp", "load").sort()).toEqual(["projectId", "region", "serviceAccountJson"]);
    expect(requiredKeys("azure", "load").sort()).toEqual(["storageAccount", "storageAccountKey"]);
  });

  it("requires an Azure app registration for deployment but not for loads", () => {
    const storageOnly = { storageAccount: "deltalake", storageAccountKey: "k" };
    expect(cap("azure", storageOnly, "load").ready).toBe(true);
    const deploy = cap("azure", storageOnly, "deploy");
    expect(deploy.ready).toBe(false);
    expect(deploy.missing.map((m) => m.label)).toEqual([
      "Directory (tenant) ID",
      "Application (client) ID",
      "Client secret value",
      "Subscription ID",
      "Resource group",
    ]);

    const full = {
      ...storageOnly,
      tenantId: "11111111-1111-1111-1111-111111111111",
      clientId: "22222222-2222-2222-2222-222222222222",
      clientSecret: "s",
      subscriptionId: "33333333-3333-3333-3333-333333333333",
      resourceGroup: "rg-delta",
    };
    expect(cap("azure", full, "deploy").ready).toBe(true);
    expect(assessCredentials("azure", full).warnings).toEqual([]);
    const appOnly = { tenantId: full.tenantId, clientId: full.clientId, clientSecret: full.clientSecret, subscriptionId: full.subscriptionId, resourceGroup: full.resourceGroup };
    expect(cap("azure", appOnly, "load").ready).toBe(true);
    expect(cap("azure", appOnly, "deploy").ready).toBe(true);
  });

  it("needs no extra credentials beyond the access key / service account for AWS and GCP deploys", () => {
    const aws = { accessKeyId: "AKIAIOSFODNN7EXAMPLE", secretAccessKey: "s", region: "us-east-1" };
    expect(cap("aws", aws, "load").ready).toBe(true);
    expect(cap("aws", aws, "deploy").ready).toBe(true);

    const gcp = { serviceAccountJson: SA, region: "US" };
    expect(cap("gcp", gcp, "load").ready).toBe(true);
    expect(cap("gcp", gcp, "deploy").ready).toBe(true);
  });

  it("only demands a separate project id when the key file has none", () => {
    const noProject = JSON.stringify({ client_email: "a@b.iam.gserviceaccount.com", private_key: "k" });
    const status = cap("gcp", { serviceAccountJson: noProject, region: "US" }, "load");
    expect(status.ready).toBe(false);
    expect(status.missing.map((m) => m.label)).toContain("Project ID");
  });

  it("warns on malformed values without blocking", () => {
    const w = assessCredentials("azure", {
      storageAccount: "Delta_Lake_Prod",
      storageAccountKey: "k",
      tenantId: "not-a-guid",
      clientId: "22222222-2222-2222-2222-222222222222",
      clientSecret: "s",
      subscriptionId: "33333333-3333-3333-3333-333333333333",
      resourceGroup: "rg",
    });
    expect(w.warnings.map((x) => x.key).sort()).toEqual(["storageAccount", "tenantId"]);
    expect(cap("azure", { storageAccount: "Delta_Lake_Prod", storageAccountKey: "k" }, "load").ready).toBe(true);
  });

  it("flags invalid or incomplete service account JSON", () => {
    expect(assessCredentials("gcp", { serviceAccountJson: "{oops" }).warnings[0].message).toContain("not valid JSON");
    expect(
      assessCredentials("gcp", { serviceAccountJson: JSON.stringify({ project_id: "p" }) }).warnings[0].message,
    ).toContain("client_email");
  });

  it("documents where every required credential comes from", () => {
    for (const spec of Object.values(CREDENTIAL_SPECS)) {
      expect(spec.summary.length).toBeGreaterThan(20);
      for (const group of spec.groups) {
        expect(group.where.length).toBeGreaterThan(10);
        expect(group.description.length).toBeGreaterThan(20);
      }
    }
  });
});
