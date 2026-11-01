/**
 * Post-deployment verification policy.
 *
 * A deployment is only "succeeded" once the provider itself reports success AND
 * every resource Delta expected reads back as present. Until then the
 * deployment stays "running" (verifying) and the dashboard keeps polling.
 *
 * If the resources have still not appeared one hour after the deployment
 * started, it is reported as failed and offered for redeploy / AI fix.
 *
 * Pure module — shared by the server and the tests.
 */

/** How long resources are given to appear before the deployment is called failed. */
export const VERIFY_WINDOW_MS = 60 * 60 * 1000;

export type VerifyResource = {
  name: string;
  type: string;
  state: "healthy" | "creating" | "missing" | "failed" | "unknown";
};

export function azureFinalizationResource(mode: string): VerifyResource | null {
  if (!["arm-provisioning", "arm-finishing", "arm-failed"].includes(mode)) return null;
  return { name: "Dataset and Synapse pipeline", type: "azure-finalization", state: mode === "arm-failed" ? "failed" : "creating" };
}

export function azureFinalizationLeaseExpired(startedAt: string | null | undefined, now = Date.now()) {
  const started = Date.parse(startedAt ?? "");
  return Number.isFinite(started) && started < now - 20 * 60_000;
}

export function awsFinalizationResource(mode: string): VerifyResource | null {
  if (!["cloudformation-provisioning", "cloudformation-finishing", "aws-native-finishing", "aws-failed"].includes(mode)) return null;
  return { name: "Dataset and Athena transformations", type: "aws-finalization", state: mode === "aws-failed" ? "failed" : "creating" };
}

export function gcpFinalizationResource(mode: string): VerifyResource | null {
  if (!["native-provisioning", "native-finishing", "gcp-failed"].includes(mode)) return null;
  return { name: "Dataset and BigQuery transformations", type: "gcp-finalization", state: mode === "gcp-failed" ? "failed" : "creating" };
}

export type VerifyInput = {
  /** When the deployment was first started. */
  startedAt: string | number;
  /** Provider's own normalised state for the deployment/stack. */
  providerState: "succeeded" | "failed" | "running" | "unknown";
  /** Provider's own status text, for the reason line. */
  providerStatus?: string;
  /** What the provider says exists right now. */
  resources: VerifyResource[];
  /** Provider error message, when it gave one. */
  providerError?: string | null;
  now?: number;
};

export type VerifyDecision = {
  status: "succeeded" | "failed" | "running";
  /** True only when every expected object was read back from the provider. */
  verified: boolean;
  /** Offer redeploy / fix-with-AI in the dashboard. */
  needsFix: boolean;
  reason: string;
  /** Milliseconds left in the one-hour verification window (0 once elapsed). */
  remainingMs: number;
  /** Resources the provider says are still being created. */
  pending: string[];
  /** Resources the provider cannot find or that failed. */
  missing: string[];
};

function started(value: string | number) {
  const t = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(t) ? t : Date.now();
}

function list(resources: VerifyResource[], states: VerifyResource["state"][]) {
  return resources.filter((r) => states.includes(r.state)).map((r) => `${r.name} (${r.type})`);
}

export function decideVerification(input: VerifyInput): VerifyDecision {
  const now = input.now ?? Date.now();
  const elapsed = Math.max(now - started(input.startedAt), 0);
  const remainingMs = Math.max(VERIFY_WINDOW_MS - elapsed, 0);
  const expired = remainingMs === 0;

  const pending = list(input.resources, ["creating", "unknown"]);
  const missing = list(input.resources, ["missing", "failed"]);
  const healthy = input.resources.filter((r) => r.state === "healthy");
  const allHealthy = input.resources.length > 0 && healthy.length === input.resources.length;

  if (input.providerState === "failed") {
    return {
      status: "failed",
      verified: false,
      needsFix: true,
      reason:
        input.providerError?.trim() ||
        `The provider reported ${input.providerStatus || "a failed deployment"}.`,
      remainingMs,
      pending,
      missing,
    };
  }

  if (input.providerState === "succeeded" && allHealthy) {
    return {
      status: "succeeded",
      verified: true,
      needsFix: false,
      reason: `All ${healthy.length} resource${healthy.length === 1 ? "" : "s"} confirmed in the provider.`,
      remainingMs,
      pending: [],
      missing: [],
    };
  }

  if (expired) {
    const detail = missing.length
      ? `still not there: ${missing.join(", ")}`
      : pending.length
        ? `still being created: ${pending.join(", ")}`
        : "the provider never confirmed any resources";
    return {
      status: "failed",
      verified: false,
      needsFix: true,
      reason: `An hour passed without the resources appearing — ${detail}.`,
      remainingMs: 0,
      pending,
      missing,
    };
  }

  const waiting = missing.length + pending.length;
  return {
    status: "running",
    verified: false,
    needsFix: false,
    reason:
      input.providerState === "succeeded"
        ? `Provider reported success; waiting for ${waiting || "the"} resource${waiting === 1 ? "" : "s"} to read back (${Math.ceil(remainingMs / 60000)} min left).`
        : `Provider status ${input.providerStatus || input.providerState} — still checking (${Math.ceil(remainingMs / 60000)} min left).`,
    remainingMs,
    pending,
    missing,
  };
}

/** Human summary for the dashboard. */
export function verificationLabel(d: VerifyDecision) {
  if (d.status === "succeeded") return "verified in the provider";
  if (d.status === "failed") return d.needsFix ? "failed — needs a fix" : "failed";
  return "verifying in the provider";
}
