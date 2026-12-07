export type Provider = "aws" | "gcp" | "azure";

export type ColumnDef = { name: string; type: "string" | "integer" | "float" | "boolean" | "timestamp" | "date" };

export type LoadTarget = {
  /** bucket / container / GCS bucket name */
  bucket?: string;
  /** object key prefix */
  prefix?: string;
  /** warehouse database / dataset / schema name */
  database?: string;
  /** warehouse table name */
  table?: string;
  region?: string;
};

export type LoadLogger = (
  step: string,
  message: string,
  opts?: { level?: "info" | "warn" | "error"; detail?: unknown },
) => Promise<void>;

export type LoadInput = {
  idempotencyKey?: string;
  credentials: Record<string, unknown>;
  target: LoadTarget;
  file: { name: string; bytes: Uint8Array; contentType: string };
  columns: ColumnDef[];
  log: LoadLogger;
};

export type LoadResult = {
  location: string;
  warehouse?: string;
  notes?: string[];
  ddl?: string;
};

export function sanitizeName(input: string, fallback = "delta") {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s || fallback;
}

export function sanitizeBucket(input: string, fallback = "deltadata") {
  const s = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 60);
  const safeFallback = fallback.toLowerCase().replace(/[^a-z0-9]+/g, "");
  return s.length >= 3 ? s : safeFallback.length >= 3 ? safeFallback.slice(0, 60) : "deltadata";
}
