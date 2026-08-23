/**
 * Deterministic synthetic dataset generators used by the flow and regression
 * suites. Seeded PRNG so every run produces byte-identical CSV text.
 */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Explicit, automatically-validated pass/fail bounds for a stress fixture. */
export type StressThresholds = {
  minRows: number;
  maxRows: number;
  minColumns: number;
  /** band for the worst column's null percentage */
  minMaxNullPct: number;
  maxMaxNullPct: number;
  /** band for duplicate rows as a percentage of profiled rows */
  minDuplicatePct: number;
  maxDuplicatePct: number;
  minTopCardinality: number;
  maxConstantColumns: number;
  minIssues: number;
  maxIssues: number;
  /** band for the cheapest cloud's monthly estimate, USD */
  minCheapestUsd: number;
  maxCheapestUsd: number;
  /** max acceptable (dearest - cheapest) / cheapest, percent */
  maxSpreadPct: number;
  maxRuntimeMs: number;
  minCellsPerSecond: number;
};

export type SyntheticSpec = {
  name: string;
  fileName: string;
  seed: number;
  rows: number;
  /** fraction of cells blanked in nullable columns, 0-1 */
  nullRate: number;
  /** fraction of rows duplicated verbatim, 0-1 */
  duplicateRate: number;
  /** region distribution; weights need not sum to 1 */
  regions: Record<string, number>;
  schema: "orders" | "events" | "iot" | "finance" | "wide_events";
  /** multiplier applied to the fixture's on-disk size when estimating cost, so
   * small deterministic fixtures can still stress production-scale pricing */
  costScaleFactor?: number;
  /** multiplies the identifier key space on high-cardinality columns (default 1) */
  cardinalityScale?: number;
  /** exponent applied to zipf/region weights: >1 concentrates, <1 flattens (default 1) */
  skewExponent?: number;
  /** per-fixture overrides on top of defaultThresholds() */
  thresholds?: Partial<StressThresholds>;

  /** expectations the flow suite asserts against */
  expect: {
    minColumns: number;
    expectDuplicates: boolean;
    expectHighNullColumn: boolean;
    /** at least one column with a single distinct value */
    expectConstantColumn?: boolean;
    /** minimum distinct values on the highest-cardinality column */
    minTopCardinality?: number;
  };
};

/** Bounds derived from the fixture's own knobs; per-fixture `thresholds` win. */
export function defaultThresholds(spec: SyntheticSpec): StressThresholds {
  const nullPct = spec.nullRate * 100;
  const dupPct = (spec.duplicateRate / (1 + spec.duplicateRate)) * 100;
  return {
    minRows: spec.rows,
    maxRows: Math.ceil(spec.rows * (1 + spec.duplicateRate) * 1.2) + 25,
    minColumns: spec.expect.minColumns,
    minMaxNullPct: spec.expect.expectHighNullColumn ? Math.max(nullPct - 12, 20.01) : 0,
    maxMaxNullPct: spec.expect.expectHighNullColumn ? Math.min(nullPct + 12, 100) : 20,
    minDuplicatePct: spec.expect.expectDuplicates ? Math.max(dupPct - 5, 0.01) : 0,
    maxDuplicatePct: spec.expect.expectDuplicates ? dupPct + 8 : 0,
    minTopCardinality: spec.expect.minTopCardinality ?? 2,
    maxConstantColumns: spec.expect.expectConstantColumn === false ? 0 : 8,
    minIssues: 0,
    maxIssues: 60,
    minCheapestUsd: 5,
    maxCheapestUsd: 5e6,
    maxSpreadPct: 600,
    maxRuntimeMs: 8000,
    minCellsPerSecond: 20000,
  };
}


export const SYNTHETIC_DATASETS: SyntheticSpec[] = [
  {
    name: "Retail orders (clean, balanced regions)",
    fileName: "orders_clean.csv",
    seed: 11,
    rows: 1200,
    nullRate: 0,
    duplicateRate: 0,
    regions: { "us-east": 1, "us-west": 1, emea: 1, apac: 1 },
    schema: "orders",
    expect: { minColumns: 7, expectDuplicates: false, expectHighNullColumn: false },
  },
  {
    name: "Retail orders (dirty: nulls + duplicates, skewed regions)",
    fileName: "orders_dirty.csv",
    seed: 12,
    rows: 1500,
    nullRate: 0.35,
    duplicateRate: 0.08,
    regions: { "us-east": 8, emea: 1, apac: 1 },
    schema: "orders",
    expect: { minColumns: 7, expectDuplicates: true, expectHighNullColumn: true },
  },
  {
    name: "Clickstream events (wide, high cardinality)",
    fileName: "events.csv",
    seed: 13,
    rows: 2000,
    nullRate: 0.05,
    duplicateRate: 0.01,
    regions: { "us-east": 3, "us-west": 2, emea: 2, apac: 1, latam: 1 },
    schema: "events",
    expect: { minColumns: 8, expectDuplicates: true, expectHighNullColumn: false },
  },
  {
    name: "IoT telemetry (numeric heavy, single region)",
    fileName: "iot.csv",
    seed: 14,
    rows: 3000,
    nullRate: 0.3,
    duplicateRate: 0,
    regions: { "us-west": 1 },
    schema: "iot",
    expect: { minColumns: 6, expectDuplicates: false, expectHighNullColumn: true },
  },
  {
    name: "Finance ledger (decimals, negative values)",
    fileName: "finance.csv",
    seed: 15,
    rows: 900,
    nullRate: 0.02,
    duplicateRate: 0.03,
    regions: { emea: 5, "us-east": 4, apac: 1 },
    schema: "finance",
    expect: { minColumns: 7, expectDuplicates: true, expectHighNullColumn: false },
  },
  {
    name: "Wide clickstream (extreme cardinality, zipf region skew)",
    fileName: "wide_events_skew.csv",
    costScaleFactor: 250000,

    seed: 21,
    rows: 4000,
    nullRate: 0.03,
    duplicateRate: 0,
    regions: { "us-east": 100, "us-west": 12, emea: 4, apac: 2, latam: 1, mea: 1 },
    schema: "wide_events",
    thresholds: { minCheapestUsd: 550, maxCheapestUsd: 900, maxSpreadPct: 60 },
    expect: {
      minColumns: 16,
      expectDuplicates: false,
      expectHighNullColumn: false,
      expectConstantColumn: true,
      minTopCardinality: 3500,
    },
  },
  {
    name: "Sparse telemetry (95% nulls, single region)",
    fileName: "iot_sparse.csv",
    thresholds: { minCheapestUsd: 40, maxCheapestUsd: 70 },
    seed: 22,
    rows: 2500,
    nullRate: 0.95,
    duplicateRate: 0,
    regions: { "us-west": 1 },
    schema: "iot",
    expect: {
      minColumns: 6,
      expectDuplicates: false,
      expectHighNullColumn: true,
      expectConstantColumn: true,
    },
  },
  {
    name: "Duplicate-heavy ledger (60% verbatim duplication)",
    fileName: "finance_dupes.csv",
    thresholds: { minCheapestUsd: 40, maxCheapestUsd: 70, minDuplicatePct: 30, maxDuplicatePct: 45 },
    seed: 23,
    rows: 1000,
    nullRate: 0.4,
    duplicateRate: 0.6,
    regions: { emea: 40, "us-east": 1 },
    schema: "finance",
    expect: {
      minColumns: 7,
      expectDuplicates: true,
      expectHighNullColumn: true,
    },
  },

];

const SCHEMAS: Record<SyntheticSpec["schema"], { header: string[]; nullable: string[] }> = {
  orders: {
    header: ["order_id", "customer_id", "order_date", "region", "channel", "quantity", "unit_price"],
    nullable: ["region", "channel", "unit_price"],
  },
  events: {
    header: ["event_id", "session_id", "user_id", "event_ts", "region", "page", "device", "duration_ms"],
    nullable: ["user_id", "device"],
  },
  iot: {
    header: ["reading_id", "device_id", "reading_ts", "region", "temperature_c", "humidity_pct"],
    nullable: ["temperature_c", "humidity_pct"],
  },
  finance: {
    header: ["txn_id", "account_id", "posted_date", "region", "currency", "amount", "balance_after"],
    nullable: ["currency", "amount"],
  },
  // Deliberately wide + high cardinality: hashed ids, a constant column, and a
  // long-tail categorical to stress cost, cardinality and quality profiling.
  wide_events: {
    header: [
      "event_uid",
      "trace_id",
      "session_id",
      "user_id",
      "account_id",
      "event_ts",
      "region",
      "availability_zone",
      "page_url",
      "referrer_host",
      "device",
      "os_version",
      "app_build",
      "experiment_variant",
      "schema_version",
      "latency_ms",
      "payload_bytes",
      "revenue_usd",
    ],
    nullable: ["referrer_host", "revenue_usd"],
  },
};

/** Deterministic 32-bit hex hash, used for high-cardinality identifier columns. */
function hex(rand: () => number, len: number) {
  let s = "";
  for (let i = 0; i < len; i++) s += "0123456789abcdef"[Math.floor(rand() * 16)];
  return s;
}

/** Zipf-ish pick: index 0 dominates, tail decays as 1/(rank+1)^exponent. */
function zipfPick<T>(rand: () => number, values: T[], exponent = 1): T {
  const weights = values.map((_, i) => 1 / Math.pow(i + 1, exponent));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rand() * total;
  for (let i = 0; i < values.length; i++) {
    r -= weights[i];
    if (r <= 0) return values[i];
  }
  return values[values.length - 1];
}


function pickRegion(rand: () => number, regions: Record<string, number>, exponent = 1) {
  const entries = Object.entries(regions).map(([k, w]) => [k, Math.pow(w, exponent)] as const);
  const total = entries.reduce((a, [, w]) => a + w, 0);
  let r = rand() * total;
  for (const [k, w] of entries) {
    r -= w;
    if (r <= 0) return k;
  }
  return entries[entries.length - 1][0];
}

function buildRow(spec: SyntheticSpec, i: number, rand: () => number): string[] {
  const skew = spec.skewExponent ?? 1;
  const card = spec.cardinalityScale ?? 1;
  const region = pickRegion(rand, spec.regions, skew);
  const day = 1 + Math.floor(rand() * 28);
  const month = 1 + Math.floor(rand() * 9);
  const date = `2026-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  switch (spec.schema) {
    case "orders":
      return [
        `ORD-${100000 + i}`,
        `CUST-${String(1 + Math.floor(rand() * Math.round(300 * card))).padStart(4, "0")}`,
        date,
        region,
        ["web", "mobile", "partner"][Math.floor(rand() * 3)],
        String(1 + Math.floor(rand() * 12)),
        (4.5 + rand() * 495).toFixed(2),
      ];
    case "events":
      return [
        `EVT-${200000 + i}`,
        `SESS-${String(1 + Math.floor(rand() * Math.round(800 * card))).padStart(5, "0")}`,
        `USR-${String(1 + Math.floor(rand() * Math.round(500 * card))).padStart(5, "0")}`,
        `${date}T${String(Math.floor(rand() * 24)).padStart(2, "0")}:00:00Z`,
        region,
        ["/", "/pricing", "/docs", "/checkout"][Math.floor(rand() * 4)],
        ["ios", "android", "desktop"][Math.floor(rand() * 3)],
        String(50 + Math.floor(rand() * 60000)),
      ];
    case "iot":
      return [
        `RD-${300000 + i}`,
        `DEV-${String(1 + Math.floor(rand() * Math.round(60 * card))).padStart(4, "0")}`,
        `${date}T${String(Math.floor(rand() * 24)).padStart(2, "0")}:30:00Z`,
        region,
        (-10 + rand() * 55).toFixed(3),
        (10 + rand() * 85).toFixed(2),
      ];
    case "finance":
      return [
        `TXN-${400000 + i}`,
        `ACC-${String(1 + Math.floor(rand() * Math.round(200 * card))).padStart(5, "0")}`,
        date,
        region,
        ["USD", "EUR", "GBP"][Math.floor(rand() * 3)],
        ((rand() < 0.4 ? -1 : 1) * rand() * 5000).toFixed(2),
        (rand() * 90000).toFixed(2),
      ];
    case "wide_events":
      return [
        `evt_${hex(rand, 16)}${i}`,
        hex(rand, 32),
        `sess_${hex(rand, 12)}`,
        `usr_${hex(rand, 10)}`,
        `acct_${String(1 + Math.floor(rand() * Math.round(25000 * card))).padStart(6, "0")}`,
        `${date}T${String(Math.floor(rand() * 24)).padStart(2, "0")}:${String(Math.floor(rand() * 60)).padStart(2, "0")}:00Z`,
        region,
        `${region}-${1 + Math.floor(rand() * 3)}`,
        `https://app.example.com/${zipfPick(rand, ["", "pricing", "docs", "checkout", "settings", "admin", "beta"], skew)}`,
        zipfPick(rand, ["google.com", "x.com", "news.ycombinator.com", "reddit.com", "partner.example.net"], skew),
        zipfPick(rand, ["desktop", "ios", "android", "tablet", "tv"], skew),
        `${zipfPick(rand, ["17", "16", "15", "14"], skew)}.${Math.floor(rand() * 9)}.${Math.floor(rand() * 9)}`,
        `build-${2000 + Math.floor(rand() * Math.round(800 * card))}`,
        zipfPick(rand, ["control", "variant_a", "variant_b", "variant_c"], skew),
        "v3",
        String(5 + Math.floor(rand() * 9000)),
        String(200 + Math.floor(rand() * 250000)),
        (rand() < 0.85 ? 0 : rand() * 480).toFixed(2),
      ];
  }

}

export function generateCsv(spec: SyntheticSpec): string {
  const rand = mulberry32(spec.seed);
  const { header, nullable } = SCHEMAS[spec.schema];
  const nullIdx = nullable.map((n) => header.indexOf(n));
  const rows: string[][] = [];
  for (let i = 0; i < spec.rows; i++) {
    const row = buildRow(spec, i, rand);
    for (const idx of nullIdx) {
      if (rand() < spec.nullRate) row[idx] = "";
    }
    rows.push(row);
    if (spec.duplicateRate > 0 && rand() < spec.duplicateRate) rows.push([...row]);
  }
  return [header.join(","), ...rows.map((r) => r.join(","))].join("\n") + "\n";
}

export function csvBytes(spec: SyntheticSpec): number {
  return new TextEncoder().encode(generateCsv(spec)).byteLength;
}
