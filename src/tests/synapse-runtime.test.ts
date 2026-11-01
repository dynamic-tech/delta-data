import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureScheduleTrigger, runPipelineAndWait } from "@/lib/cloud/synapse.server";

const target = { tenantId: "tenant", clientId: "client", clientSecret: "secret", workspace: "orders" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Synapse runtime", () => {
  it("waits past Cancelling and returns the failed activity's useful error", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ runId: "run-1" }))
      .mockResolvedValueOnce(json({ status: "Cancelling" }))
      .mockResolvedValueOnce(json({ status: "Cancelled" }))
      .mockResolvedValueOnce(json({ value: [{ activityName: "bootstrap", error: { message: "Storage authorization failed" } }] }));
    vi.stubGlobal("fetch", fetchMock);
    const pending = runPipelineAndWait(target, "token", "pipeline");
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ status: "Cancelled", message: "bootstrap: Storage authorization failed" });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("stops an existing started trigger before updating it and confirms restart", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({ properties: { runtimeState: "Started" } }))
      .mockResolvedValueOnce(json({}, 202))
      .mockResolvedValueOnce(json({ properties: { runtimeState: "Stopped" } }))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({}, 202))
      .mockResolvedValueOnce(json({ properties: { runtimeState: "Started" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(ensureScheduleTrigger(target, "token", "daily", "pipeline", "0 6 * * *")).resolves.toBe("daily");
    expect(fetchMock.mock.calls[1][0]).toContain("/daily/stop?");
    expect(fetchMock.mock.calls[3][1].method).toBe("PUT");
    expect(fetchMock.mock.calls[4][0]).toContain("/daily/start?");
  });

  it("creates a new trigger without attempting to stop a missing one", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({}))
      .mockResolvedValueOnce(json({}, 202))
      .mockResolvedValueOnce(json({ properties: { runtimeState: "Started" } }));
    vi.stubGlobal("fetch", fetchMock);
    await ensureScheduleTrigger(target, "token", "daily", "pipeline", "0 6 * * *");
    expect(fetchMock.mock.calls.some((call) => String(call[0]).includes("/stop?"))).toBe(false);
  });
});