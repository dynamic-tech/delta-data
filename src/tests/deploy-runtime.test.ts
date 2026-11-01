import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { DeploySpec } from "@/lib/deploy/package";

const mocks = vi.hoisted(() => ({ build: vi.fn(), credentials: vi.fn(), signed: vi.fn(), verifyAws: vi.fn(), query: vi.fn(), awsLoad: vi.fn(), gcpLoad: vi.fn(), job: vi.fn(), dataset: vi.fn(), inspect: vi.fn(), verify: vi.fn(), events: vi.fn() }));
vi.mock("@/lib/deploy/build.server", () => ({ buildDeployPackageFor: mocks.build }));
vi.mock("@/lib/crypto/credentials.server", () => ({ loadCredentials: mocks.credentials }));
vi.mock("@/lib/cloud/sigv4.server", () => ({ signedFetch: mocks.signed }));
vi.mock("@/lib/cloud/aws-verify.server", () => ({ verifyAwsObjects: mocks.verifyAws }));
vi.mock("@/lib/cloud/query.server", () => ({ executeWarehouseSql: mocks.query }));
vi.mock("@/lib/cloud/aws.server", () => ({ runAwsLoad: mocks.awsLoad }));
vi.mock("@/lib/cloud/gcp.server", async (original) => ({ ...await original<typeof import("@/lib/cloud/gcp.server")>(), gcpAccessToken: async () => "token", runGcpLoad: mocks.gcpLoad, submitBigQueryJob: mocks.job, ensureBigQueryDataset: mocks.dataset }));
vi.mock("@/lib/deploy/describe.server", () => ({ inspectDeployment: mocks.inspect }));
vi.mock("@/lib/deploy/verify.server", () => ({ verifyDeployment: mocks.verify }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from: () => ({ insert: mocks.events }) } }));

import { executeDeployment, refreshDeploymentStatus } from "@/lib/deploy/apply.server";
import { BigQueryJobPending } from "@/lib/cloud/gcp.server";

const baseSpec: DeploySpec = { provider: "aws", projectName: "orders", region: "us-east-1", bucket: "delta-orders", prefix: "bronze", bronze: { database: "bronze", table: "orders" }, silver: { database: "silver", table: "orders" }, gold: null, columns: [{ name: "id", type: "integer" }], steps: [{ id: "silver", name: "Silver", layer: "silver", sql: 'CREATE OR REPLACE VIEW "silver"."orders" AS SELECT * FROM "bronze"."orders"', target: { database: "silver", table: "orders" } }], scheduleCron: null };
const resources = [{ kind: "s3-bucket", id: "delta-orders", status: "created" }, { kind: "athena-workgroup", id: "delta-orders-wg", status: "created" }, { kind: "glue-database", id: "bronze", status: "created" }, { kind: "glue-database", id: "silver", status: "created" }, { kind: "glue-table", id: "bronze.orders", status: "created" }];

function database(provider: "aws" | "gcp", initial: Record<string, unknown> = {}) {
  const row: Record<string, unknown> = { id: "deployment-1", workspace_id: "workspace", status: "running", provider, connection_id: "connection", pipeline_id: "pipeline", load_run_id: null, mode: "cloudformation", ...initial };
  const updates: Record<string, unknown>[] = [];
  const from = (table: string) => {
    const data = () => table === "cloud_deployments" ? { ...row } : table === "cloud_connections" ? { provider, region: provider === "gcp" ? "US" : "us-east-1" } : table === "pipelines" ? { dataset_id: "dataset", config: {} } : { storage_path: "workspace/orders.csv" };
    const builder = {
      select: () => builder, eq: () => builder, insert: () => builder,
      update: (patch: Record<string, unknown>) => { if (table === "cloud_deployments") { updates.push(patch); Object.assign(row, patch); } return builder; },
      maybeSingle: async () => ({ data: data(), error: null }), single: async () => ({ data: data(), error: null }),
      then: (resolve: (value: unknown) => void) => resolve({ data: data(), error: null }),
    };
    return builder;
  };
  const download = vi.fn().mockResolvedValue({ data: new Blob(["id\n1\n"]), error: null });
  return { sb: { from, storage: { from: () => ({ download }) } } as unknown as SupabaseClient<Database>, row, updates, download };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.credentials.mockResolvedValue({ accessKeyId: "key", secretAccessKey: "secret", serviceAccountJson: { client_email: "runner@example.com", private_key: "mock-key", project_id: "project" } });
  mocks.build.mockImplementation(async () => ({ spec: structuredClone(baseSpec), files: [{ filename: "terraform/main.tf", content: 'provider "aws" {}\nresource "aws_s3_bucket" "lake" { bucket = "delta-orders" }\n' }] }));
  mocks.verifyAws.mockResolvedValue(resources).mockResolvedValueOnce(resources.map((resource) => resource.kind === "athena-workgroup" ? { ...resource, status: "missing" } : resource));
  mocks.query.mockResolvedValue({ executed: true, rows: [], externalRef: "query" });
  mocks.awsLoad.mockResolvedValue({ location: "s3://delta-orders/bronze/orders/orders.csv" });
  mocks.gcpLoad.mockResolvedValue({ location: "gs://delta-orders/bronze/orders/orders.csv" });
  mocks.job.mockResolvedValue({ status: { state: "DONE" } });
  mocks.dataset.mockResolvedValue(undefined);
  mocks.events.mockResolvedValue({ error: null });
  mocks.inspect.mockResolvedValue({ providerStatus: "CREATE_COMPLETE", status: "running", resources: [] });
  mocks.verify.mockResolvedValue({ status: "succeeded", reason: "verified", verified: true });
  mocks.signed.mockImplementation(async (_credentials, _service, input: { body: string }) => {
    const action = new URLSearchParams(input.body).get("Action");
    if (action === "GetTemplate") return new Response("<Error><Message>Stack does not exist</Message></Error>", { status: 400 });
    if (action === "DescribeStacks") return new Response("<DescribeStacksResponse><StackStatus>CREATE_COMPLETE</StackStatus></DescribeStacksResponse>");
    return new Response("<CreateStackResponse><StackId>arn:aws:cloudformation:us-east-1:123:stack/delta-orders/id</StackId></CreateStackResponse>");
  });
});
afterEach(() => vi.useRealTimers());

describe("cloud deployment source and finalization", () => {
  it("keeps a running BigQuery job pending and resumes the same deployment job IDs", async () => {
    const spec = { ...baseSpec, provider: "gcp" as const, region: "US", gcpProjectId: "project" };
    mocks.build.mockResolvedValue({ spec, files: [{ filename: "terraform/main.tf", content: 'provider "google" {}\nresource "google_storage_bucket" "lake" { name = "delta-orders" }\n' }] });
    mocks.job.mockRejectedValueOnce(new BigQueryJobPending({ projectId: "project", jobId: "delta_deployment1_step_0", location: "US" }));
    const db = database("gcp");
    expect(await executeDeployment({ sb: db.sb, userId: "user", workspaceId: "workspace", connectionId: "connection", pipelineId: "pipeline" })).toMatchObject({ status: "running", mode: "native-provisioning" });
    expect(db.row.needs_fix).toBe(false);
    await refreshDeploymentStatus({ sb: db.sb, userId: "user", workspaceId: "workspace", deploymentId: "deployment-1" });
    expect(mocks.job.mock.calls.slice(0, 2).map((call) => call[4])).toEqual(["delta_deployment1_step_0", "delta_deployment1_step_0"]);
    expect(db.row.mode).toBe("native");
  });

  it("lands AWS source before creating and probing Athena layers", async () => {
    vi.useFakeTimers();
    const db = database("aws");
    const pending = executeDeployment({ sb: db.sb, userId: "user", workspaceId: "workspace", connectionId: "connection", pipelineId: "pipeline" });
    await vi.waitFor(() => expect(db.updates.some((patch) => patch.mode === "cloudformation-finishing")).toBe(true));
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ status: "succeeded" });
    expect(db.download).toHaveBeenCalledWith("workspace/orders.csv");
    expect(mocks.awsLoad.mock.calls[0][0]).toMatchObject({ target: { bucket: "delta-orders", database: "bronze", table: "orders" } });
    expect(mocks.awsLoad.mock.invocationCallOrder[0]).toBeLessThan(mocks.query.mock.invocationCallOrder[0]);
    expect(mocks.query).toHaveBeenCalledTimes(3);
    expect(mocks.query.mock.calls[0][0].athenaWorkgroup).toBe("delta-orders-wg");
    const create = mocks.signed.mock.calls.find((call) => new URLSearchParams(call[2].body).get("Action") === "CreateStack")!;
    expect(JSON.parse(new URLSearchParams(create[2].body).get("TemplateBody")!).Resources).not.toHaveProperty("DataLakeBucket");
  });

  it("does not execute Athena SQL when AWS dependencies cannot be confirmed", async () => {
    vi.useFakeTimers();
    mocks.verifyAws.mockResolvedValueOnce([{ kind: "s3-bucket", id: "delta-orders", status: "missing" }]);
    const db = database("aws");
    const pending = executeDeployment({ sb: db.sb, userId: "user", workspaceId: "workspace", connectionId: "connection", pipelineId: "pipeline" });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ status: "failed" });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(db.row.mode).toBe("aws-failed");
  });

  it("lands BigQuery bronze before transformations and uses deployment-scoped job IDs", async () => {
    const spec = { ...baseSpec, provider: "gcp" as const, region: "US", gcpProjectId: "project" };
    mocks.build.mockResolvedValue({ spec, files: [{ filename: "terraform/main.tf", content: 'provider "google" {}\nresource "google_storage_bucket" "lake" { name = "delta-orders" }\n' }] });
    const db = database("gcp");
    expect(await executeDeployment({ sb: db.sb, userId: "user", workspaceId: "workspace", connectionId: "connection", pipelineId: "pipeline" })).toMatchObject({ status: "succeeded" });
    expect(mocks.gcpLoad.mock.calls[0][0].idempotencyKey).toBe("deployment-1");
    expect(mocks.gcpLoad.mock.invocationCallOrder[0]).toBeLessThan(mocks.job.mock.invocationCallOrder[0]);
    expect(mocks.job.mock.calls.map((call) => call[4])).toEqual(["delta_deployment1_step_0", "delta_deployment1_probe_0", "delta_deployment1_probe_1"]);
    expect(db.updates.some((patch) => patch.mode === "native-finishing")).toBe(true);
    expect((db.row.resources as Array<{ id: string }>).map((resource) => resource.id)).toContain("project.bronze.orders");
  });

  it("resumes AWS data setup after a pending CloudFormation stack completes", async () => {
    const db = database("aws", { mode: "cloudformation-provisioning", external_ref: "arn:aws:cloudformation:us-east-1:123:stack/delta-orders/id", validation: { awsSpec: baseSpec, awsFinalizationStartedAt: new Date().toISOString() } });
    mocks.verifyAws.mockReset().mockResolvedValue(resources);
    expect(await refreshDeploymentStatus({ sb: db.sb, userId: "user", workspaceId: "workspace", deploymentId: "deployment-1" })).toMatchObject({ status: "succeeded" });
    expect(mocks.awsLoad).toHaveBeenCalledOnce();
    expect(mocks.query).toHaveBeenCalledTimes(3);
    expect(db.row.mode).toBe("cloudformation");
  });
});