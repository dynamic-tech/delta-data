import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureBigQueryDataset, ensureGcpSchedule, normalizeGcpLocation, submitBigQueryJob, waitForBigQueryJob } from "@/lib/cloud/gcp.server";
import { awsSchedule, gcpPipelineSql, gcpSchedule } from "@/lib/cloud/pipeline-defs";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("BigQuery job completion", () => {
  it("updates an existing scheduled pipeline found on a later listing page", async () => {
    const name = "projects/project/locations/US/transferConfigs/config";
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"nextPageToken":"next"}')).mockResolvedValueOnce(new Response(JSON.stringify({ transferConfigs: [{ name, displayName: "Delta bronze.orders", dataSourceId: "scheduled_query" }] }))).mockResolvedValueOnce(new Response(JSON.stringify({ name })));
    vi.stubGlobal("fetch", fetchMock);
    expect(await ensureGcpSchedule("token", { provider: "gcp", projectName: "orders", gcpProjectId: "project", bucket: "lake", prefix: "bronze", region: "US", bronze: { database: "bronze", table: "orders" }, columns: [{ name: "id", type: "integer" }], steps: [], scheduleCron: "0 9 * * *" }, "runner@project.iam.gserviceaccount.com")).toBe(name);
    expect(fetchMock.mock.calls[1][0]).toContain("pageToken=next");
    expect(fetchMock.mock.calls[2][1].method).toBe("PATCH");
    expect(fetchMock.mock.calls[2][0]).toContain("serviceAccountName=runner%40project.iam.gserviceaccount.com");
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).params.query).toContain("LOAD DATA OVERWRITE");
  });

  it("converts daily and weekly cron without changing its meaning", () => {
    expect(gcpSchedule("5 9 * * *")).toBe("every day 09:05");
    expect(gcpSchedule("30 8 * * 1,5")).toBe("every mon,fri 08:30");
    expect(awsSchedule("30 8 * * 0")).toBe("cron(30 8 ? * SUN *)");
    expect(() => gcpSchedule("0 */2 * * *")).toThrow("not supported");
    expect(() => awsSchedule("0 25 * * *")).toThrow("out of range");
  });

  it("reloads bronze before every transformation in the scheduled BigQuery script", () => {
    const sql = gcpPipelineSql({ provider: "gcp", projectName: "orders", bucket: "lake", prefix: "bronze", region: "US", bronze: { database: "bronze", table: "orders" }, columns: [{ name: "id", type: "integer" }], steps: [{ id: "silver", layer: "silver", name: "Silver", target: { database: "silver", table: "orders" }, sql: "CREATE OR REPLACE TABLE `silver.orders` AS SELECT * FROM `bronze.orders`;" }, { id: "gold", layer: "gold", name: "Gold", target: { database: "gold", table: "orders" }, sql: "CREATE OR REPLACE TABLE `gold.orders` AS SELECT * FROM `silver.orders`;" }] });
    expect(sql).toContain("LOAD DATA OVERWRITE `bronze.orders` (`id` INT64)");
    expect(sql.indexOf("LOAD DATA")).toBeLessThan(sql.indexOf("CREATE OR REPLACE TABLE `silver"));
    expect(sql.indexOf("CREATE OR REPLACE TABLE `silver")).toBeLessThan(sql.indexOf("CREATE OR REPLACE TABLE `gold"));
  });

  it("rejects an existing dataset in a different location", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"location":"EU"}')));
    await expect(ensureBigQueryDataset("token", "project", "silver", "US")).rejects.toThrow("Dataset location cannot be changed");
  });

  it("does not interpret dataset permission errors as missing resources", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"error":{"message":"denied"}}', { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(ensureBigQueryDataset("token", "project", "silver", "US")).rejects.toThrow("denied");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("checks the location after a concurrent dataset creation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response('{"error":{"message":"missing"}}', { status: 404 })).mockResolvedValueOnce(new Response('{"error":{"message":"exists"}}', { status: 409 })).mockResolvedValueOnce(new Response('{"location":"us"}')));
    await ensureBigQueryDataset("token", "project", "silver", "US");
  });

  it("normalizes multi-regions without corrupting regional location names", () => {
    expect(normalizeGcpLocation("us")).toBe("US");
    expect(normalizeGcpLocation("EUROPE-WEST1")).toBe("europe-west1");
  });
  const reference = { projectId: "project", jobId: "job-1", location: "europe-west1" };

  it("reuses a caller-supplied job ID after a transient submission failure", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"error":{"message":"Unavailable"}}', { status: 503 })).mockResolvedValueOnce(new Response('{"jobReference":{"jobId":"job-1"}}')).mockResolvedValueOnce(new Response('{"status":{"state":"DONE"}}'));
    vi.stubGlobal("fetch", fetchMock);
    const pending = submitBigQueryJob("token", reference.projectId, reference.location, { query: { query: "SELECT 1", useLegacySql: false } }, reference.jobId);
    await vi.runAllTimersAsync();
    await pending;
    expect(fetchMock.mock.calls[0][1].body).toBe(fetchMock.mock.calls[1][1].body);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).jobReference).toEqual(reference);
  });

  it("recovers an already-created job instead of starting a duplicate", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response('{"error":{"message":"Already exists"}}', { status: 409 })).mockResolvedValueOnce(new Response('{"status":{"state":"DONE"}}')));
    await expect(submitBigQueryJob("token", "project", "US", { query: { query: "SELECT 1" } }, "job-1")).resolves.toHaveProperty("status.state", "DONE");
  });

  it("waits for DONE and sends the job's location", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"status":{"state":"RUNNING"}}')).mockResolvedValueOnce(new Response('{"status":{"state":"DONE"},"statistics":{"load":{"outputRows":"2"}}}'));
    vi.stubGlobal("fetch", fetchMock);
    const pending = waitForBigQueryJob("token", reference);
    await vi.runAllTimersAsync();
    expect(await pending).toHaveProperty("statistics.load.outputRows", "2");
    expect(fetchMock.mock.calls[0][0]).toContain("location=europe-west1");
  });

  it("does not treat DONE with errorResult as success", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"status":{"state":"DONE","errorResult":{"message":"Invalid CSV"}}}')));
    await expect(waitForBigQueryJob("token", reference)).rejects.toThrow("Invalid CSV");
  });

  it("reports polling authorization failures", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"error":{"message":"Permission denied"}}', { status: 403 })));
    await expect(waitForBigQueryJob("token", reference)).rejects.toThrow("Permission denied");
  });

  it("does not report a timed-out running job as loaded", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockImplementation(() => Promise.resolve(new Response('{"status":{"state":"RUNNING"}}'))));
    const assertion = expect(waitForBigQueryJob("token", reference, 4000)).rejects.toThrow("completion was not verified");
    await vi.runAllTimersAsync();
    await assertion;
  });
});