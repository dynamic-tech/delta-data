/** Shared (browser-safe) shapes for live provider status and resource inventory. */
export type LiveResource = {
  /** Provider-native name or id (bucket name, table id, stack resource id). */
  name: string;
  /** Provider resource type, e.g. AWS::S3::Bucket, bigquery-table. */
  type: string;
  state: "healthy" | "creating" | "missing" | "failed" | "unknown";
  /** Provider's own status text, when it gives one. */
  detail?: string;
  /** Logical name inside the template, when the provider has one. */
  logicalName?: string;
  /** Deep link into the provider console, when one can be built. */
  url?: string;
};

export type LiveDeployment = {
  deploymentId: string;
  provider: string;
  /** Provider's own status string, e.g. CREATE_COMPLETE / Succeeded / verified. */
  providerStatus: string;
  /** Delta's normalised status, kept in step with the provider. */
  status: string;
  externalRef: string | null;
  detail: string | null;
  resources: LiveResource[];
  checkedAt: string;
  /** Set when live inspection could not run (no credentials, no reference yet). */
  unavailable?: string;
};
