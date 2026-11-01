import { afterEach, describe, expect, it, vi } from "vitest";
import { AwsV4Signer } from "aws4fetch";
import { s3BucketUrl, signedFetch } from "@/lib/cloud/sigv4.server";
import { executeWarehouseSql } from "@/lib/cloud/query.server";
import { glueDatabaseExists, s3BucketExists } from "@/lib/cloud/aws-verify.server";
import { validateCloudCsv } from "@/lib/cloud/csv-source";
import { athenaSqlForStep, buildAppendSql, buildGoldSql, buildMergeSql, buildSilverSql } from "@/lib/pipelines/sql";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("AWS request signing", () => {
  it("uses TLS-compatible path-style URLs for dotted S3 bucket names", () => {
    expect(s3BucketUrl("data.example", "us-east-1")).toBe("https://s3.us-east-1.amazonaws.com/data.example");
    expect(s3BucketUrl("data-example", "us-east-1")).toBe("https://data-example.s3.us-east-1.amazonaws.com");
  });

  it("distinguishes Glue missing resources from access denied errors", async () => {
    const credentials = { accessKeyId: "example", secretAccessKey: "secret", region: "us-east-1" };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response('{"__type":"EntityNotFoundException"}', { status: 400 })).mockResolvedValueOnce(new Response('{"__type":"AccessDeniedException"}', { status: 400 })));
    expect(await glueDatabaseExists(credentials, "bronze")).toBe("missing");
    expect(await glueDatabaseExists(credentials, "bronze")).toBe("no-permission");
  });

  it("rejects an S3 wrong-region response instead of treating the bucket as missing", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 301 })));
    await expect(s3BucketExists({ accessKeyId: "example", secretAccessKey: "secret", region: "us-east-1" }, "lake")).rejects.toThrow("AWS resource read failed");
  });

  it("executes Athena DDL in the requested workgroup without requiring query rows", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(new Response('{"QueryExecutionId":"query-1"}')).mockResolvedValueOnce(new Response('{"QueryExecution":{"StatementType":"DDL","Status":{"State":"SUCCEEDED"}}}'));
    vi.stubGlobal("fetch", fetchMock);
    const pending = executeWarehouseSql({ provider: "aws", credentials: { accessKeyId: "example", secretAccessKey: "secret" }, region: "us-east-1", workBucket: "lake", athenaWorkgroup: "delta-wg" }, 'CREATE OR REPLACE VIEW "silver"."orders" AS SELECT 1');
    expect(await pending).toMatchObject({ executed: true, rows: [], externalRef: "query-1" });
    const request = fetchMock.mock.calls[0][0] as Request;
    const payload = await request.json();
    expect(payload.WorkGroup).toBe("delta-wg");
    expect(payload.ClientRequestToken.length).toBeGreaterThanOrEqual(32);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("signs the exact encoded S3 path and temporary session token", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-11-01T12:00:00Z"));
    const credentials = { accessKeyId: "example", secretAccessKey: "example-secret", sessionToken: "temporary-token", region: "us-east-1" };
    const url = "https://example-bucket.s3.us-east-1.amazonaws.com/bronze/orders%20%231%3F%F0%9F%93%84.csv";
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    await signedFetch(credentials, "s3", { url, method: "PUT", body: "id\n1" });
    const request = fetchMock.mock.calls[0][0] as Request;
    const reference = new AwsV4Signer({ ...credentials, service: "s3", url, method: "PUT", body: "id\n1", datetime: "20261101T120000Z" });
    expect(reference.encodedPath).not.toContain("%2520");
    expect(request.url).toBe(url);
    expect(request.headers.get("x-amz-security-token")).toBe("temporary-token");
    expect(request.headers.get("authorization")).toBe(await reference.authHeader());
  });
});

describe("Athena lake SQL", () => {
  it("rejects unsupported CSV newlines and schema mismatches before upload", () => {
    const input = { file: { name: "orders.csv", contentType: "text/csv", bytes: new TextEncoder().encode('name,amount\n"two\nlines",5\n') }, columns: [{ name: "name", type: "string" as const }, { name: "amount", type: "float" as const }] };
    expect(() => validateCloudCsv(input, false)).toThrow("embedded newlines");
    expect(() => validateCloudCsv(input, true)).not.toThrow();
    expect(() => validateCloudCsv({ ...input, columns: input.columns.slice(0, 1) }, true)).toThrow("deployment schema");
    expect(() => validateCloudCsv({ ...input, file: { ...input.file, name: "orders.json" } }, true)).toThrow("requires a UTF-8 CSV");
  });

  const source = { database: "bronze", table: "orders" };
  const target = { database: "silver", table: "orders" };
  const columns = [{ name: "name", type: "string" as const }, { name: "amount", type: "float" as const }];

  it("generates repeatable views with valid Athena text casts", () => {
    const silver = buildSilverSql({ dialect: "athena", source, target, columns });
    const gold = buildGoldSql({ dialect: "athena", source: target, target: { database: "gold", table: "totals" }, dimensions: ["name"], measures: [{ column: "amount", agg: "sum" }] });
    expect(silver).toContain('CREATE OR REPLACE VIEW "silver"."orders"');
    expect(silver).toContain('CAST("name" AS VARCHAR)');
    expect(silver).not.toContain("AS STRING");
    expect(gold).toContain('CREATE OR REPLACE VIEW "gold"."totals"');
  });

  it("adapts old generated SQL without altering its SELECT body", () => {
    const legacy = 'CREATE OR REPLACE TABLE "silver"."orders" AS\nSELECT NULLIF(TRIM(CAST("name" AS STRING)), \'\') FROM "bronze"."orders";';
    expect(athenaSqlForStep(legacy)).toBe(legacy.replace("REPLACE TABLE", "REPLACE VIEW").replace("AS STRING", "AS VARCHAR"));
  });

  it("does not emit writes against non-writable CSV views", () => {
    expect(() => buildMergeSql({ dialect: "athena", source, target, columns, mergeKeys: ["name"] })).toThrow("Iceberg");
    expect(() => buildAppendSql({ dialect: "athena", source, target, columns })).toThrow("writable Athena table");
  });
});