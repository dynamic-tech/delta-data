import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

/** Azure accounts available to the caller, for the readiness page's picker. */
export const listAzureAccounts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("cloud_connections")
      .select("id, label, region, scope, status, tenant_id, subscription_id")
      .eq("provider", "azure")
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    return { accounts: data ?? [] };
  });

/** Asks Azure itself whether every prerequisite for Delta is in place. */
export const azureReadiness = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ connectionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data: conn, error } = await context.supabase
      .from("cloud_connections")
      .select("id, provider")
      .eq("id", data.connectionId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!conn) throw new Error("Cloud account not found");
    if (conn.provider !== "azure") throw new Error("This check only applies to Azure accounts");

    const { loadCredentials } = await import("@/lib/crypto/credentials.server");
    const cred = await loadCredentials(data.connectionId, { workspaceId: ws.id, userId: context.userId });
    if (!cred) throw new Error("No credentials stored for this Azure account yet");

    const { checkAzureReadiness } = await import("@/lib/cloud/readiness.server");
    return checkAzureReadiness({ connectionId: data.connectionId, credentials: cred });
  });

/** AWS accounts available to the caller, for the readiness page's picker. */
export const listAwsAccounts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { data, error } = await context.supabase
      .from("cloud_connections")
      .select("id, label, region, scope, status")
      .eq("provider", "aws")
      .order("created_at", { ascending: true });
    if (error) throw new Error(error.message);
    return { accounts: data ?? [] };
  });

/** Asks AWS itself whether every prerequisite for Delta is in place. */
export const awsReadiness = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ connectionId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data: conn, error } = await context.supabase
      .from("cloud_connections")
      .select("id, provider")
      .eq("id", data.connectionId)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!conn) throw new Error("Cloud account not found");
    if (conn.provider !== "aws") throw new Error("This check only applies to AWS accounts");

    const { loadCredentials } = await import("@/lib/crypto/credentials.server");
    const cred = await loadCredentials(data.connectionId, { workspaceId: ws.id, userId: context.userId });
    if (!cred) throw new Error("No credentials stored for this AWS account yet");

    const { checkAwsReadiness } = await import("@/lib/cloud/readiness-aws.server");
    return checkAwsReadiness({ connectionId: data.connectionId, credentials: cred });
  });
