/**
 * Confirms a deployment against the provider and keeps Delta's record honest.
 *
 * A deployment stays "running" (verifying) until the provider reports success
 * AND every resource reads back as present. If the resources have still not
 * appeared an hour after the deployment started, it is recorded as failed and
 * flagged for redeploy / AI fix.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { decideVerification, VERIFY_WINDOW_MS, type VerifyDecision, type VerifyResource } from "@/lib/deploy/verify";
import type { LiveDeployment } from "@/lib/deploy/live";

type Client = SupabaseClient<Database>;

export type VerifyOutcome = VerifyDecision & {
  deploymentId: string;
  live: LiveDeployment | null;
  /** Set when the provider could not be read at all. */
  unavailable?: string;
};

export async function verifyDeployment(args: {
  sb: Client;
  userId: string;
  workspaceId: string;
  deploymentId: string;
}): Promise<VerifyOutcome> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: dep } = await args.sb
    .from("cloud_deployments")
    .select("id, workspace_id, status, started_at, verify_deadline_at, needs_fix, provider")
    .eq("id", args.deploymentId)
    .maybeSingle();
  if (!dep) throw new Error("Deployment not found");
  if (dep.workspace_id !== args.workspaceId) throw new Error("That deployment belongs to another workspace.");

  const { inspectDeployment } = await import("@/lib/deploy/describe.server");
  let live: LiveDeployment | null = null;
  try {
    live = await inspectDeployment({
      sb: args.sb,
      userId: args.userId,
      workspaceId: args.workspaceId,
      deploymentId: args.deploymentId,
    });
  } catch {
    live = null;
  }

  const startedAt = (dep.started_at as string | null) ?? new Date().toISOString();
  const deadline = (dep.verify_deadline_at as string | null) ?? new Date(Date.parse(startedAt) + VERIFY_WINDOW_MS).toISOString();

  if (!live || live.unavailable) {
    const base = decideVerification({ startedAt, providerState: "unknown", providerStatus: "unreadable", resources: [] });
    await args.sb
      .from("cloud_deployments")
      .update({ last_checked_at: new Date().toISOString(), verify_deadline_at: deadline })
      .eq("id", dep.id);
    return {
      ...base,
      status: (dep.status as VerifyDecision["status"]) ?? "running",
      deploymentId: dep.id,
      live,
      reason: live?.unavailable ?? "Delta could not read this cloud account, so nothing was confirmed.",
      ...(live?.unavailable ? { unavailable: live.unavailable } : { unavailable: "Live status unavailable" }),
    };
  }

  const providerState: "succeeded" | "failed" | "running" | "unknown" =
    live.status === "succeeded" ? "succeeded" : live.status === "failed" ? "failed" : live.status === "running" ? "running" : "unknown";

  const decision = decideVerification({
    startedAt,
    providerState,
    providerStatus: live.providerStatus,
    providerError: live.detail,
    resources: live.resources as VerifyResource[],
  });

  const now = new Date().toISOString();
  await args.sb
    .from("cloud_deployments")
    .update({
      status: decision.status,
      error: decision.status === "failed" ? decision.reason : null,
      needs_fix: decision.needsFix,
      verified_at: decision.verified ? now : null,
      last_checked_at: now,
      verify_deadline_at: deadline,
      resources: live.resources as never,
      finished_at: decision.status === "running" ? null : now,
    })
    .eq("id", dep.id);

  if (decision.status !== dep.status || decision.needsFix !== dep.needs_fix) {
    await supabaseAdmin.from("cloud_deployment_events").insert({
      deployment_id: dep.id,
      workspace_id: args.workspaceId,
      step: "verify",
      level: decision.status === "failed" ? "error" : decision.status === "succeeded" ? "info" : "warn",
      message: decision.reason,
      detail: { providerStatus: live.providerStatus, pending: decision.pending, missing: decision.missing } as never,
    });
  }

  return { ...decision, deploymentId: dep.id, live };
}
