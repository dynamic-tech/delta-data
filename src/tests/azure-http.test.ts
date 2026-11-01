import { afterEach, describe, expect, it, vi } from "vitest";
import { armList, armRequest } from "@/lib/cloud/azure-http.server";
import { validateArmTemplate } from "@/lib/cloud/azure-target.server";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("ARM long-running operations", () => {
  const accepted = () => new Response("{}", { status: 202, headers: { "azure-asyncoperation": "https://management.azure.com/operations/1", "retry-after": "0" } });

  it("returns polling authorization errors immediately", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(accepted()).mockResolvedValueOnce(new Response(JSON.stringify({ error: { code: "AuthorizationFailed", message: "Missing operation permission" } }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await armRequest("token", "PUT", "/resource", { waitForCompletion: true });
    expect(result).toMatchObject({ ok: false, status: 403, error: { code: "AuthorizationFailed" } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("polls the resource when a provider omits async headers", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"properties":{"provisioningState":"Creating"}}', { status: 201, headers: { "retry-after": "0" } })).mockResolvedValueOnce(new Response('{"properties":{"provisioningState":"Succeeded"}}'));
    vi.stubGlobal("fetch", fetchMock);
    const pending = armRequest("token", "PUT", "/resource", { apiVersion: "2023-01-01", waitForCompletion: true });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: true });
    expect(fetchMock.mock.calls[1][0]).toBe("https://management.azure.com/resource?api-version=2023-01-01");
  });

  it("does not silently return a truncated Azure resource list", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('{"value":[{"id":"1"}],"nextLink":"https://management.azure.com/page2"}')));
    expect(await armList("token", "/resources", "2023-01-01", 1)).toMatchObject({ ok: false, error: { code: "IncompleteAzureList" } });
  });

  it("does not forward ARM bearer tokens to an untrusted polling endpoint", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response("{}", { status: 202, headers: { "azure-asyncoperation": "https://example.com/operation", "retry-after": "0" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(armRequest("token", "PUT", "/resource", { waitForCompletion: true })).rejects.toThrow("ARM requests must use");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not treat a missing async status as success", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(accepted()).mockResolvedValue(new Response("{}")));
    const pending = armRequest("token", "PUT", "/resource", { waitForCompletion: true, timeoutMs: 1000 });
    await vi.runAllTimersAsync();
    expect(await pending).toMatchObject({ ok: false, error: { code: "OperationTimedOut" } });
  });

  it("accepts a Location operation completing with no content", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 202, headers: { location: "https://management.azure.com/operations/1", "retry-after": "0" } })).mockResolvedValueOnce(new Response(null, { status: 204 })));
    expect(await armRequest("token", "POST", "/resource", { waitForCompletion: true })).toMatchObject({ ok: true, status: 204 });
  });

  it("preserves nested errors from a failed operation", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(accepted()).mockResolvedValueOnce(new Response(JSON.stringify({ status: "Failed", error: { code: "QuotaExceeded", message: "No quota" } }))));
    expect(await armRequest("token", "PUT", "/resource", { waitForCompletion: true })).toMatchObject({ ok: false, error: { code: "QuotaExceeded" } });
  });

  it("honors Retry-After returned by the polling endpoint", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValueOnce(accepted()).mockResolvedValueOnce(new Response('{"status":"Running"}', { headers: { "retry-after": "60" } })).mockResolvedValueOnce(new Response('{"status":"Succeeded"}'));
    vi.stubGlobal("fetch", fetchMock);
    const pending = armRequest("token", "PUT", "/resource", { waitForCompletion: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toMatchObject({ ok: true });
  });

  it("waits for asynchronous template validation and sends a JSON object", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(accepted()).mockResolvedValueOnce(new Response('{"status":"Failed","error":{"code":"InvalidTemplate","message":"Bad template"}}'));
    vi.stubGlobal("fetch", fetchMock);
    const target = { token: "token", tenantId: "tenant", subscriptionId: "sub", subscriptionName: null, resourceGroup: "rg", location: "eastus" };
    expect(await validateArmTemplate(target, "deploy", { resources: [] })).toMatchObject({ ok: false });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ properties: { mode: "Incremental", template: { resources: [] } } });
  });
});