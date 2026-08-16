import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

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
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { data: conn } = await context.supabase
      .from("cloud_connections")
      .select("id")
      .eq("id", data.connectionId)
      .maybeSingle();
    if (!conn) throw new Error("Connection not found");

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("cloud_credentials")
      .upsert(
        { connection_id: data.connectionId, user_id: context.userId, payload: data.payload },
        { onConflict: "connection_id" },
      );
    if (error) throw new Error(error.message);

    await context.supabase.from("cloud_connections").update({ status: "ready" }).eq("id", data.connectionId);
    return { ok: true };
  });

export const connectionCredentialStatus = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data } = await supabaseAdmin
      .from("cloud_credentials")
      .select("connection_id")
      .eq("user_id", context.userId);
    return (data ?? []).map((r) => r.connection_id);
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
    const { executeLoadRun } = await import("@/lib/cloud/runner.server");
    return executeLoadRun({
      userId: context.userId,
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
