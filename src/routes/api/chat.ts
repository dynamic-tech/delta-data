import { createFileRoute } from "@tanstack/react-router";
import {
  convertToModelMessages,
  streamText,
  stepCountIs,
  tool,
  type UIMessage,
} from "ai";
import { z } from "zod";
import { createLovableAiGatewayProvider } from "@/lib/ai-gateway.server";
import { DATA_ENGINEER_SYSTEM_PROMPT } from "@/lib/system-prompt";
import { compareAllClouds, estimateCost, type CloudProvider, type Pattern, type Tier } from "@/lib/cost-tables";

type ChatRequestBody = {
  messages?: UIMessage[];
  threadId?: string;
  bearer?: string;
};

async function getSupabaseForUser(bearer: string) {
  const { createClient } = await import("@supabase/supabase-js");
  const url = process.env.SUPABASE_URL!;
  const key = process.env.SUPABASE_PUBLISHABLE_KEY!;
  const isNew = key.startsWith("sb_");
  return createClient(url, key, {
    global: {
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        if (isNew && headers.get("Authorization") === `Bearer ${key}`) headers.delete("Authorization");
        headers.set("apikey", key);
        if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${bearer}`);
        return fetch(input, { ...init, headers });
      },
      headers: { Authorization: `Bearer ${bearer}` },
    },
    auth: { storage: undefined, persistSession: false, autoRefreshToken: false },
  });
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = (await request.json()) as ChatRequestBody;
        const messages = body.messages;
        const threadId = body.threadId;
        if (!Array.isArray(messages) || !threadId) {
          return new Response("messages and threadId required", { status: 400 });
        }
        const authHeader = request.headers.get("authorization") ?? "";
        const bearer = authHeader.replace(/^Bearer\s+/i, "");
        if (!bearer) return new Response("Unauthorized", { status: 401 });

        const apiKey = process.env.LOVABLE_API_KEY;
        if (!apiKey) return new Response("Missing LOVABLE_API_KEY", { status: 500 });

        const supabase = await getSupabaseForUser(bearer);
        const { data: userData, error: userErr } = await supabase.auth.getUser(bearer);
        if (userErr || !userData?.user) return new Response("Unauthorized", { status: 401 });
        const userId = userData.user.id;

        // Verify thread ownership
        const { data: thread } = await supabase
          .from("threads")
          .select("id, user_id, title")
          .eq("id", threadId)
          .maybeSingle();
        if (!thread || thread.user_id !== userId) return new Response("Forbidden", { status: 403 });

        // Persist last user message (idempotent by ai_message_id)
        const lastUser = [...messages].reverse().find((m) => m.role === "user");
        if (lastUser) {
          await supabase.from("messages").upsert(
            {
              thread_id: threadId,
              user_id: userId,
              role: "user",
              parts: lastUser.parts as unknown as Record<string, unknown>[],
              ai_message_id: lastUser.id,
            },
            { onConflict: "ai_message_id", ignoreDuplicates: true },
          );
        }

        // Auto-title from first user message
        if (thread.title === "New conversation" && lastUser) {
          const firstText = (lastUser.parts as Array<{ type: string; text?: string }>)
            .filter((p) => p.type === "text")
            .map((p) => p.text ?? "")
            .join(" ")
            .slice(0, 80);
          if (firstText) {
            await supabase
              .from("threads")
              .update({ title: firstText, updated_at: new Date().toISOString() })
              .eq("id", threadId);
          }
        } else {
          await supabase.from("threads").update({ updated_at: new Date().toISOString() }).eq("id", threadId);
        }

        const gateway = createLovableAiGatewayProvider(apiKey);
        const model = gateway("google/gemini-3-flash-preview");

        const result = streamText({
          model,
          system: DATA_ENGINEER_SYSTEM_PROMPT,
          messages: await convertToModelMessages(messages),
          stopWhen: stepCountIs(50),
          tools: {
            profileDataset: tool({
              description:
                "Fetch the stored profile (column stats + quality issues + cleaning proposals) for a dataset the user has uploaded or described.",
              inputSchema: z.object({ datasetId: z.string().uuid() }),
              execute: async ({ datasetId }) => {
                const { data: ds } = await supabase.from("datasets").select("*").eq("id", datasetId).maybeSingle();
                if (!ds) return { error: "Dataset not found" };
                const { data: profile } = await supabase
                  .from("dataset_profiles")
                  .select("*")
                  .eq("dataset_id", datasetId)
                  .order("created_at", { ascending: false })
                  .limit(1)
                  .maybeSingle();
                return {
                  dataset: {
                    name: ds.name,
                    sourceType: ds.source_type,
                    rowCount: ds.row_count,
                    columnCount: ds.column_count,
                    sizeBytes: ds.size_bytes,
                    sampleRows: ds.sample_rows,
                    description: ds.description,
                  },
                  profile: profile
                    ? {
                        columnStats: profile.column_stats,
                        qualityIssues: profile.quality_issues,
                        cleaningProposals: profile.cleaning_proposals,
                      }
                    : null,
                };
              },
            }),
            listDatasets: tool({
              description: "List all datasets the user has registered in this workspace.",
              inputSchema: z.object({}),
              execute: async () => {
                const { data } = await supabase
                  .from("datasets")
                  .select("id, name, source_type, row_count, column_count, size_bytes, description")
                  .order("created_at", { ascending: false })
                  .limit(20);
                return { datasets: data ?? [] };
              },
            }),
            estimateCost: tool({
              description:
                "Estimate monthly cloud data-platform cost for a workload. Returns cost breakdown for one cloud, or set compareAll=true to compare AWS/GCP/Azure side by side.",
              inputSchema: z.object({
                cloud: z.enum(["aws", "gcp", "azure"]).optional(),
                compareAll: z.boolean().optional(),
                storageGb: z.number().nonnegative(),
                tbScannedPerMonth: z.number().nonnegative(),
                computeHoursPerMonth: z.number().nonnegative(),
                etlHoursPerMonth: z.number().nonnegative(),
                egressGbPerMonth: z.number().nonnegative(),
                tier: z.enum(["simple", "standard", "enterprise"]),
              }),
              execute: async (input) => {
                if (input.compareAll || !input.cloud) {
                  return { comparison: compareAllClouds(input) };
                }
                return { estimate: estimateCost({ ...input, cloud: input.cloud as CloudProvider }) };
              },
            }),
            recommendArchitecture: tool({
              description:
                "Persist a recommended architecture plan the user has agreed to explore. Returns the plan id which can be linked in follow-up messages.",
              inputSchema: z.object({
                title: z.string(),
                cloud: z.enum(["aws", "gcp", "azure"]),
                pattern: z.enum(["star", "snowflake", "medallion", "lakehouse"]),
                tier: z.enum(["simple", "standard", "enterprise"]),
                datasetId: z.string().uuid().nullable().optional(),
                rationale: z.string(),
                diagramMd: z.string().describe("Mermaid diagram in markdown fenced block, e.g. ```mermaid\\nflowchart LR ...```"),
                requirements: z.record(z.string(), z.any()).optional(),
                costEstimate: z.record(z.string(), z.any()).optional(),
              }),
              execute: async (input) => {
                const { data, error } = await supabase
                  .from("architecture_plans")
                  .insert({
                    user_id: userId,
                    thread_id: threadId,
                    dataset_id: input.datasetId ?? null,
                    title: input.title,
                    cloud: input.cloud as CloudProvider,
                    pattern: input.pattern as Pattern,
                    tier: input.tier as Tier,
                    rationale: input.rationale,
                    diagram_md: input.diagramMd,
                    requirements: input.requirements ?? null,
                    cost_estimate: input.costEstimate ?? null,
                  })
                  .select("id")
                  .single();
                if (error) return { error: error.message };
                return { planId: data.id, url: `/plans/${data.id}` };
              },
            }),
            generateArtifact: tool({
              description:
                "Attach a generated code artifact (SQL DDL, dbt model, Terraform, Bicep, CloudFormation, Airflow DAG) to a saved plan.",
              inputSchema: z.object({
                planId: z.string().uuid(),
                kind: z.enum(["sql_ddl", "dbt", "terraform", "bicep", "cloudformation", "airflow_dag"]),
                filename: z.string(),
                content: z.string().min(1),
              }),
              execute: async (input) => {
                const { data, error } = await supabase
                  .from("generated_artifacts")
                  .insert({
                    plan_id: input.planId,
                    user_id: userId,
                    kind: input.kind,
                    filename: input.filename,
                    content: input.content,
                  })
                  .select("id")
                  .single();
                if (error) return { error: error.message };
                return { artifactId: data.id };
              },
            }),
            listConnections: tool({
              description: "List the user's configured cloud connections (metadata only, no credentials).",
              inputSchema: z.object({}),
              execute: async () => {
                const { data } = await supabase
                  .from("cloud_connections")
                  .select("id, provider, label, region, status")
                  .order("created_at", { ascending: false });
                return { connections: data ?? [] };
              },
            }),
            executeLoad: tool({
              description:
                "Actually execute the load: uploads the dataset's raw file to the connected cloud's object storage and registers/loads it into the warehouse (S3+Glue, GCS+BigQuery, or Blob+Synapse external table). Requires a connection with stored credentials. Confirm the target names with the user first.",
              inputSchema: z.object({
                datasetId: z.string().uuid(),
                connectionId: z.string().uuid(),
                planId: z.string().uuid().nullable().optional(),
                bucket: z.string().optional(),
                prefix: z.string().optional(),
                database: z.string().optional(),
                table: z.string().optional(),
                region: z.string().optional(),
              }),
              execute: async (input) => {
                const { executeLoadRun } = await import("@/lib/cloud/runner.server");
                const result = await executeLoadRun({
                  userId,
                  datasetId: input.datasetId,
                  connectionId: input.connectionId,
                  planId: input.planId ?? null,
                  threadId,
                  target: {
                    bucket: input.bucket,
                    prefix: input.prefix,
                    database: input.database,
                    table: input.table,
                    region: input.region,
                  },
                });
                return { ...result, url: `/runs/${result.runId}` };
              },
            }),
            getLoadRun: tool({
              description: "Fetch the status and step-by-step event log of a load run.",
              inputSchema: z.object({ runId: z.string().uuid() }),
              execute: async ({ runId }) => {
                const { data: run } = await supabase.from("load_runs").select("*").eq("id", runId).maybeSingle();
                if (!run) return { error: "Run not found" };
                const { data: events } = await supabase
                  .from("load_run_events")
                  .select("step, level, message, created_at")
                  .eq("run_id", runId)
                  .order("created_at", { ascending: true });
                return { run, events: events ?? [] };
              },
            }),
          },
        });

        return result.toUIMessageStreamResponse({
          originalMessages: messages,
          onFinish: async ({ responseMessage }) => {
            try {
              await supabase.from("messages").upsert(
                {
                  thread_id: threadId,
                  user_id: userId,
                  role: "assistant",
                  parts: responseMessage.parts as unknown as Record<string, unknown>[],
                  ai_message_id: responseMessage.id,
                },
                { onConflict: "ai_message_id", ignoreDuplicates: true },
              );
            } catch (err) {
              console.error("[chat] failed to persist assistant message", err);
            }
          },
        });
      },
    },
  },
});
