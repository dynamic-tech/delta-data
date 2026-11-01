import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareAzureStorageCredentials, runAzureLoad } from "@/lib/cloud/azure.server";

vi.mock("@/lib/cloud/azure-target.server", () => ({
  resolveAzureTarget: vi.fn().mockResolvedValue({ token: "arm-token", subscriptionId: "sub", resourceGroup: "rg", location: "eastus" }),
}));

afterEach(() => vi.unstubAllGlobals());

const credentials = { storageAccount: "deltalake", storageAccountKey: btoa("test-key") };
const input = () => ({ credentials, target: { bucket: "uploads", prefix: "bronze/raw", table: "orders" }, file: { name: "orders #1?.csv", bytes: new TextEncoder().encode("id\n1\n"), contentType: "text/csv" }, columns: [{ name: "id", type: "integer" as const }], log: vi.fn().mockResolvedValue(undefined) });

describe("Azure dataset landing", () => {
  it("encodes filenames without turning # and ? into URL fragments or queries", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response(null, { status: 201 })).mockResolvedValueOnce(new Response(null, { status: 201 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await runAzureLoad(input())).toMatchObject({ location: "abfss://uploads@deltalake.dfs.core.windows.net/bronze/raw/orders/" });
    expect(fetchMock.mock.calls[1][0]).toBe("https://deltalake.blob.core.windows.net/uploads/bronze/raw/orders/orders%20%231%3F.csv");
  });

  it("does not treat a deleting container as already available", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("Container is being deleted", { status: 409, headers: { "x-ms-error-code": "ContainerBeingDeleted" } })));
    await expect(runAzureLoad(input())).rejects.toThrow("container create failed (409)");
  });

  it("accepts only the already-existing container conflict", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(null, { status: 409, headers: { "x-ms-error-code": "ContainerAlreadyExists" } })).mockResolvedValueOnce(new Response(null, { status: 201 })));
    await expect(runAzureLoad(input())).resolves.toHaveProperty("location");
  });

  it("obtains keys through ARM for service-principal-only storage access", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"properties":{"isHnsEnabled":true}}')).mockResolvedValueOnce(new Response('{"keys":[{"value":"storage-key"}]}'));
    vi.stubGlobal("fetch", fetchMock);
    const prepared = await prepareAzureStorageCredentials({ tenantId: "tenant", clientId: "client", clientSecret: "secret", subscriptionId: "sub", storageAccount: "deltalake" }, {});
    expect(prepared.storageAccountKey).toBe("storage-key");
    expect(fetchMock.mock.calls[1][0]).toContain("/listKeys?api-version=2023-01-01");
    expect(fetchMock.mock.calls[1][1].method).toBe("POST");
  });
});