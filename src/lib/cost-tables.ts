// Approximate US-region monthly unit prices (USD). Refreshed manually.
// The agent always tells the user these are directional estimates, not quotes.

export type CloudProvider = "aws" | "gcp" | "azure";
export type Pattern = "star" | "snowflake" | "medallion" | "lakehouse";
export type Tier = "simple" | "standard" | "enterprise";

export const CLOUD_PRICING = {
  aws: {
    storage_per_gb_month: 0.023, // S3 Standard
    warehouse_per_tb_scanned: 5.0, // Athena
    warehouse_compute_per_hour: 0.325, // Redshift ra3.xlplus baseline
    etl_per_dpu_hour: 0.44, // Glue
    egress_per_gb: 0.09,
  },
  gcp: {
    storage_per_gb_month: 0.02, // GCS Standard
    warehouse_per_tb_scanned: 6.25, // BigQuery on-demand
    warehouse_compute_per_hour: 0.06, // BigQuery editions slot (approx / 100 slots)
    etl_per_dpu_hour: 0.44, // Dataflow vCPU baseline
    egress_per_gb: 0.12,
  },
  azure: {
    storage_per_gb_month: 0.0184, // ADLS Gen2 Hot
    warehouse_per_tb_scanned: 5.0, // Synapse Serverless
    warehouse_compute_per_hour: 1.2, // Synapse DW100c
    etl_per_dpu_hour: 0.5, // Data Factory
    egress_per_gb: 0.087,
  },
} as const;

export interface CostInputs {
  cloud: CloudProvider;
  storageGb: number;
  tbScannedPerMonth: number;
  computeHoursPerMonth: number;
  etlHoursPerMonth: number;
  egressGbPerMonth: number;
  tier: Tier;
}

export interface CostBreakdown {
  cloud: CloudProvider;
  storage: number;
  query: number;
  compute: number;
  etl: number;
  egress: number;
  overhead: number;
  total: number;
  notes: string[];
}

const TIER_MULTIPLIER: Record<Tier, number> = {
  simple: 1.0,
  standard: 1.5,
  enterprise: 2.4, // HA, DR, private networking, governance
};

export function estimateCost(inputs: CostInputs): CostBreakdown {
  const p = CLOUD_PRICING[inputs.cloud];
  const storage = inputs.storageGb * p.storage_per_gb_month;
  const query = inputs.tbScannedPerMonth * p.warehouse_per_tb_scanned;
  const compute = inputs.computeHoursPerMonth * p.warehouse_compute_per_hour;
  const etl = inputs.etlHoursPerMonth * p.etl_per_dpu_hour;
  const egress = inputs.egressGbPerMonth * p.egress_per_gb;
  const subtotal = storage + query + compute + etl + egress;
  const mult = TIER_MULTIPLIER[inputs.tier];
  const overhead = subtotal * (mult - 1);
  return {
    cloud: inputs.cloud,
    storage: round(storage),
    query: round(query),
    compute: round(compute),
    etl: round(etl),
    egress: round(egress),
    overhead: round(overhead),
    total: round(subtotal + overhead),
    notes: [
      `Tier "${inputs.tier}" applies a ${(mult).toFixed(2)}x multiplier for HA, DR, and governance overhead.`,
      "Directional estimate. Actual bills vary with region, commitment discounts, and workload patterns.",
    ],
  };
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}

export function compareAllClouds(base: Omit<CostInputs, "cloud">): CostBreakdown[] {
  return (["aws", "gcp", "azure"] as CloudProvider[]).map((cloud) =>
    estimateCost({ ...base, cloud }),
  );
}
