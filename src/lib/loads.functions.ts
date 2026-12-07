import { assertResourceNames, CLOUD_RESOURCE_FIELDS } from "@/lib/cloud/naming";
import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { requireWorkspaceAdmin, requireWorkspaceWrite, resolveWorkspace } from "@/lib/workspace.server";

const targetSchema = z
  .object({
    bucket: z.string().optional(),
    prefix: z.string().optional(),
    database: z.string().optional(),
    table: z.string().optional(),
    region: z.string().optional(),
  })
  .optional();

export const saveCredentials = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        connectionId: z.string().uuid(),
        payload: z.record(z.string(), z.string()),
        /** Explicit confirmation that an Azure account may move to another directory. */
        confirmTenantChange: z.boolean().optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: conn } = await context.supabase
      .from("cloud_connections")
      .select("id, scope, user_id, provider, tenant_id, subscription_id")
      .eq("id", data.connectionId)
      .maybeSingle();
    if (!conn) throw new Error("Connection not found");
    // Personal set-ups: only their owner may store credentials. Shared: admins only.
    const ws =
      conn.scope === "user"
        ? await requireWorkspaceWrite(context.supabase, context.userId)
        : await requireWorkspaceAdmin(context.supabase, context.userId);
    if (conn.scope === "user" && conn.user_id !== context.userId) {
      throw new Error("That provider set-up belongs to another member.");
    }

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { sealCredentials, openCredentials } = await import("@/lib/crypto/credentials.server");

    // Merge over whatever is already stored so a partial edit never wipes values
    // the member deliberately left blank (secrets are not shown back to them).
    const { data: existingRow } = await supabaseAdmin
      .from("cloud_credentials")
      .select("payload")
      .eq("connection_id", data.connectionId)
      .maybeSingle();
    const existing = existingRow ? openCredentials(existingRow.payload) : {};
    const merged: Record<string, unknown> = { ...existing };
    for (const [k, v] of Object.entries(data.payload)) {
      if (typeof v === "string" && v.trim() !== "") merged[k] = v.trim();
    }

    assertResourceNames(merged, CLOUD_RESOURCE_FIELDS);

    // Azure: remember the directory (tenant) and subscription this account belongs
    // to, and refuse a silent move to another directory on re-authentication.
    let pinUpdate: { tenant_id: string | null; subscription_id: string | null } | null = null;
    if (conn.provider === "azure") {
      const { checkTenantPin } = await import("@/lib/cloud/tenant-pin");
      const check = checkTenantPin(
        {
          tenantId: (conn.tenant_id as string | null) ?? (existing["tenantId"] as string | null) ?? null,
          subscriptionId:
            (conn.subscription_id as string | null) ?? (existing["subscriptionId"] as string | null) ?? null,
        },
        { tenantId: data.payload["tenantId"], subscriptionId: data.payload["subscriptionId"] },
        { allowChange: data.confirmTenantChange === true },
      );
      if (!check.ok) throw new Error(check.message);
      pinUpdate = { tenant_id: check.pin.tenantId, subscription_id: check.pin.subscriptionId };

      // The object ID belongs to one specific app registration in one directory.
      // If either changed, the stored ID is stale and must never be reused.
      const norm = (v: unknown) => (typeof v === "string" ? v.trim().toLowerCase() : "");
      const identityChanged =
        norm(existing["clientId"]) !== norm(merged["clientId"]) ||
        norm(existing["tenantId"]) !== norm(merged["tenantId"]);
      if (identityChanged) delete merged["servicePrincipalObjectId"];

      // Resolve and persist the service principal's object ID (the token's oid
      // claim) so role assignments and the readiness check can rely on it. A
      // failed sign-in never blocks saving — the readiness page reports it.
      const tenantId = norm(merged["tenantId"]);
      const clientId = norm(merged["clientId"]);
      const clientSecret = typeof merged["clientSecret"] === "string" ? merged["clientSecret"] : "";
      if (tenantId && clientId && clientSecret) {
        try {
          const res = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              grant_type: "client_credentials",
              client_id: clientId,
              client_secret: clientSecret,
              scope: "https://management.azure.com/.default",
            }),
          });
          if (res.ok) {
            const { access_token } = (await res.json()) as { access_token: string };
            const { tokenClaims } = await import("@/lib/cloud/azure-model");
            const oid = tokenClaims(access_token).oid;
            if (oid) merged["servicePrincipalObjectId"] = oid;
          }
        } catch {
          // Sign-in lookup is best-effort; readiness will surface the problem.
        }
      }
    }

    const { error } = await supabaseAdmin
      .from("cloud_credentials")
      .upsert(
        {
          connection_id: data.connectionId,
          user_id: context.userId,
          workspace_id: ws.id,
          payload: sealCredentials(merged) as never,
        },
        { onConflict: "connection_id" },
      );
    if (error) throw new Error(error.message);

    await context.supabase
      .from("cloud_connections")
      .update({ status: "ready", ...(pinUpdate ?? {}) })
      .eq("id", data.connectionId);
    return { ok: true, tenantId: pinUpdate?.tenant_id ?? null };
  });

export const connectionCredentialStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    // Only report status for set-ups this member can actually see (RLS filters them).
    const { data: visible } = await context.supabase.from("cloud_connections").select("id");
    const allowed = new Set((visible ?? []).map((c) => c.id));
    const { data } = await supabaseAdmin
      .from("cloud_credentials")
      .select("connection_id")
      .eq("workspace_id", ws.id);
    return (data ?? []).map((r) => r.connection_id).filter((id) => allowed.has(id));
  });

export type CredentialSummaryField = {
  key: string;
  /** Non-secret values are returned in full so the form can show them again. */
  value: string | null;
  /** True when a value is stored but withheld because the field is a secret. */
  secret: boolean;
  /** Last 4 characters of a stored secret, for recognition only. */
  hint: string | null;
};

/**
 * What is already stored for each visible connection: plain values for ordinary
 * fields (region, project id, resource group…) and a masked marker for secrets.
 * Secret values themselves are never returned to the browser.
 */
export const connectionCredentialSummary = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { openCredentials } = await import("@/lib/crypto/credentials.server");
    const { CREDENTIAL_SPECS } = await import("@/lib/cloud/credential-spec");

    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data: visible } = await context.supabase
      .from("cloud_connections")
      .select("id, provider");
    const providerOf = new Map((visible ?? []).map((c) => [c.id, c.provider as "aws" | "gcp" | "azure"]));

    const { data: rows } = await supabaseAdmin
      .from("cloud_credentials")
      .select("connection_id, payload")
      .eq("workspace_id", ws.id);

    const out: Record<string, CredentialSummaryField[]> = {};
    for (const row of rows ?? []) {
      const provider = providerOf.get(row.connection_id as string);
      if (!provider) continue; // not visible to this member
      const stored = openCredentials(row.payload);
      const secretKeys = new Set(
        CREDENTIAL_SPECS[provider].groups.flatMap((g) =>
          g.fields.filter((f) => f.secret).map((f) => f.key),
        ),
      );
      out[row.connection_id as string] = Object.entries(stored)
        .filter(([, v]) => typeof v === "string" && v.trim() !== "")
        .map(([key, v]) => {
          const value = String(v);
          const secret = secretKeys.has(key);
          return {
            key,
            value: secret ? null : value,
            secret,
            hint: secret ? value.slice(-4) : null,
          };
        });
    }
    return out;
  });

export const startLoad = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        datasetId: z.string().uuid(),
        connectionId: z.string().uuid(),
        planId: z.string().uuid().nullable().optional(),
        threadId: z.string().uuid().nullable().optional(),
        target: targetSchema,
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { executeLoadRun } = await import("@/lib/cloud/runner.server");
    return executeLoadRun({
      userId: context.userId,
      workspaceId: ws.id,
      datasetId: data.datasetId,
      connectionId: data.connectionId,
      planId: data.planId ?? null,
      threadId: data.threadId ?? null,
      target: data.target,
    });
  });

export const listRuns = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("load_runs")
      .select("id, provider, status, error, started_at, finished_at, dataset_id, plan_id, target")
      .order("started_at", { ascending: false })
      .limit(50);
    if (error) throw new Error(error.message);
    return data ?? [];
  });

export const getRun = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: run, error } = await context.supabase.from("load_runs").select("*").eq("id", data.id).single();
    if (error) throw new Error(error.message);
    const { data: events } = await context.supabase
      .from("load_run_events")
      .select("id, step, level, message, detail, created_at")
      .eq("run_id", data.id)
      .order("created_at", { ascending: true });
    return { run, events: events ?? [] };
  });

/**
 * Live-load validation: verifies stored credentials by performing a minimal
 * signed round-trip (auth → ensure bucket/container → write a tiny temporary
 * object → read it back → delete it) before any real load runs.
 */
export const validateConnection = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ connectionId: z.string().uuid(), target: targetSchema }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: conn } = await context.supabase
      .from("cloud_connections")
      .select("id, provider, region")
      .eq("id", data.connectionId)
      .maybeSingle();
    if (!conn) throw new Error("Connection not found");
    const vws = await resolveWorkspace(context.supabase, context.userId);

    const { loadCredentials } = await import("@/lib/crypto/credentials.server");
    const cred = await loadCredentials(data.connectionId, { workspaceId: vws.id });
    if (!cred) throw new Error("No credentials stored for this connection.");

    const { preflightConnection } = await import("@/lib/cloud/preflight.server");
    try {
      const result = await preflightConnection({
        provider: conn.provider as "aws" | "gcp" | "azure",
        credentials: cred,
        target: { ...(data.target ?? {}), region: data.target?.region || conn.region || undefined },
      });
      await context.supabase.from("cloud_connections").update({ status: "verified" }).eq("id", conn.id);
      return result;
    } catch (err) {
      const e = err as Error & { steps?: Array<{ step: string; ok: boolean; message: string }> };
      await context.supabase.from("cloud_connections").update({ status: "invalid" }).eq("id", conn.id);
      return {
        provider: conn.provider as "aws" | "gcp" | "azure",
        ok: false,
        steps: e.steps ?? [{ step: "failed", ok: false, message: e.message }],
        probeObject: null,
        cleanedUp: false,
      };
    }
  });
