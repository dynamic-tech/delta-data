import { logAgentError } from "@/lib/agent-errors.server";
import { createFileRoute } from "@tanstack/react-router";
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  stepCountIs,
  tool,
  type ModelMessage,
  type UIMessage,
} from "ai";
import { z } from "zod";
import { createLovableAiGatewayProvider } from "@/lib/ai-gateway.server";
import { DATA_ENGINEER_SYSTEM_PROMPT, PLATFORM_DOCTRINE, ARTIFACT_FIDELITY, VERIFIED_OBJECTS } from "@/lib/system-prompt";
import { compareAllClouds, estimateCost, type CloudProvider, type Pattern, type Tier } from "@/lib/cost-tables";
import {
  prepareContext,
  summariseOlder,
  flattenForModel,
  isBlankMessage,
  KEEP_RECENT_MESSAGES,
  type ContextMessage,
} from "@/lib/chat-context";
import {
  ToolCallGuard,
  classifyError,
  createLoopGuardTransform,
  dedupeConsecutive,
  guardTools,
  scrubStoppedReply,
  type Repetition,
} from "@/lib/chat-guards";

type ChatRequestBody = {
  messages?: UIMessage[];
  /** Newer clients send only the new message; history is rebuilt server-side. */
  message?: UIMessage;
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

type RawStep = {
  content?: Array<Record<string, unknown>>;
  text?: string;
  toolCalls?: Array<{ toolCallId?: string; toolName?: string; input?: unknown; args?: unknown }>;
  toolResults?: Array<{ toolCallId?: string; toolName?: string; output?: unknown; result?: unknown }>;
};

/**
 * Rebuild the assistant UI message parts (text, reasoning, tool calls with their
 * results) from the completed model steps so the whole reply — not just its final
 * text — is stored and replayed when the conversation is reopened.
 */
function buildAssistantParts(steps: RawStep[]): unknown[] {
  const parts: unknown[] = [];
  for (const step of steps ?? []) {
    const outputs = new Map<string, unknown>();
    for (const r of step.toolResults ?? []) {
      if (r.toolCallId) outputs.set(r.toolCallId, "output" in r ? r.output : r.result);
    }
    const content = step.content;
    if (Array.isArray(content) && content.length > 0) {
      for (const c of content) {
        const type = c["type"];
        if (type === "text" && typeof c["text"] === "string" && c["text"]) {
          parts.push({ type: "text", text: c["text"] });
        } else if (type === "reasoning" && typeof c["text"] === "string" && c["text"]) {
          parts.push({ type: "reasoning", text: c["text"] });
        } else if (type === "tool-call") {
          const callId = c["toolCallId"] as string | undefined;
          parts.push({
            type: `tool-${String(c["toolName"] ?? "unknown")}`,
            toolCallId: callId,
            state: "output-available",
            input: c["input"] ?? c["args"],
            output: callId ? outputs.get(callId) : undefined,
          });
        }
      }
      continue;
    }
    for (const call of step.toolCalls ?? []) {
      parts.push({
        type: `tool-${String(call.toolName ?? "unknown")}`,
        toolCallId: call.toolCallId,
        state: "output-available",
        input: call.input ?? call.args,
        output: call.toolCallId ? outputs.get(call.toolCallId) : undefined,
      });
    }
    if (typeof step.text === "string" && step.text) parts.push({ type: "text", text: step.text });
  }
  return parts;
}

export const Route = createFileRoute("/api/chat")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const body = (await request.json()) as ChatRequestBody;
        const incoming: UIMessage[] | undefined = body.message ? [body.message] : body.messages;
        const threadId = body.threadId;
        if (!Array.isArray(incoming) || !threadId) {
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

        // Thread must be visible to this user (RLS scopes it to their workspaces)
        const { data: thread } = await supabase
          .from("threads")
          .select("id, user_id, title, workspace_id, github_connection_id, context_summary, summary_covered_count")
          .eq("id", threadId)
          .maybeSingle();
        if (!thread) return new Response("Forbidden", { status: 403 });
        const workspaceId = thread.workspace_id as string | null;
        const threadRepoId = (thread as { github_connection_id?: string | null }).github_connection_id ?? null;

        const textOfParts = (parts: unknown) =>
          ((parts ?? []) as Array<{ type?: string; text?: string }>)
            .filter((p) => p?.type === "text")
            .map((p) => p.text ?? "")
            .join(" ")
            .replace(/\s+/g, " ")
            .trim()
            .toLowerCase();

        // Persist last user message (idempotent by ai_message_id). A resend of
        // the same text within 30s is treated as a duplicate and not stored.
        const lastUser = [...incoming].reverse().find((m) => m.role === "user");
        let duplicateOf: string | null = null;
        if (lastUser) {
          const { data: recent } = await supabase
            .from("messages")
            .select("ai_message_id, role, parts, created_at")
            .eq("thread_id", threadId)
            .order("seq", { ascending: false })
            .limit(2);
          const prevUser = (recent ?? []).find((r) => r.role === "user");
          if (
            prevUser &&
            prevUser.ai_message_id !== lastUser.id &&
            textOfParts(prevUser.parts) &&
            textOfParts(prevUser.parts) === textOfParts(lastUser.parts) &&
            Date.now() - new Date(prevUser.created_at as string).getTime() < 30_000
          ) {
            duplicateOf = prevUser.ai_message_id as string;
          }
        }
        if (lastUser && duplicateOf) {
          console.warn("[chat] duplicate prompt within 30s ignored");
          return new Response("Duplicate message ignored", { status: 409 });
        }
        if (lastUser) {
          const { error: userMsgErr } = await supabase.from("messages").upsert(
            {
              thread_id: threadId,
              user_id: userId,
              workspace_id: workspaceId,
              role: "user",
              parts: lastUser.parts as never,
              ai_message_id: lastUser.id,
            },
            { onConflict: "ai_message_id", ignoreDuplicates: true },
          );
          if (userMsgErr) {
            console.error("[chat] failed to persist user message", userMsgErr.message);
            void logAgentError({ userId, threadId, workspaceId, source: "chat.save_prompt", message: userMsgErr.message });
          }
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

        const tid: string = threadId;
        const assistantMessageId = `asst-${threadId}-${Date.now()}`;
        let assistantPersisted = false;

        // Incrementally compress older history into a saved summary, so later
        // turns send a short recap instead of an ever-growing transcript.
        async function refreshSummary() {
          try {
            const covered = threadSummary.summary_covered_count ?? 0;
            const olderCount = messages.length - KEEP_RECENT_MESSAGES;
            if (olderCount - covered < 24) return;
            const fresh = summariseOlder(messages.slice(covered, olderCount) as unknown as ContextMessage[]);
            const summarizer = streamText({
              model,
              system:
                "You compress conversation history for a data-engineering assistant. Output plain text only, at most 4000 characters. Keep decisions, chosen options, resource names, ids, errors and their causes, and open questions. Do not invent anything.",
              prompt: `Existing summary:\n${threadSummary.context_summary ?? "(none)"}\n\nNew earlier turns to fold in:\n${fresh}\n\nWrite the updated summary.`,
            });
            const text = (await summarizer.text).trim().slice(0, 6000);
            if (!text) return;
            await supabase
              .from("threads")
              .update({ context_summary: text, summary_covered_count: olderCount })
              .eq("id", tid);
          } catch (err) {
            console.error("[chat] summary refresh failed; recap fallback stays in use", err);
          }
        }

        async function persistAssistant(parts: unknown[], aiMessageId: string) {
          if (assistantPersisted) return;
          if (!Array.isArray(parts) || parts.length === 0) return;
          // Never store a blank reply — it would teach the model to answer with nothing.
          if (isBlankMessage({ role: "assistant", parts: parts as ContextMessage["parts"] })) return;
          assistantPersisted = true;
          parts = scrubStoppedReply(parts);
          try {
            const { error: asstErr } = await supabase.from("messages").upsert(
              {
                thread_id: threadId,
                user_id: userId,
                workspace_id: workspaceId,
                role: "assistant",
                parts: parts as never,
                ai_message_id: aiMessageId,
              },
              { onConflict: "ai_message_id", ignoreDuplicates: true },
            );
            if (asstErr) {
              console.error("[chat] failed to persist assistant message", asstErr.message);
              void logAgentError({ userId, threadId, workspaceId, source: "chat.save_reply", message: asstErr.message });
            }
            const { archiveThread } = await import("@/lib/conversation-archive.server");
            await archiveThread(tid);
            await refreshSummary();
          } catch (err) {
            console.error("[chat] failed to persist assistant message", err);
          }
        }

        // Repository context for this conversation, so file references in the
        // prompt ("look at delta/orders/terraform/main.tf") resolve without the
        // user having to name the repository.
        let repoContext = "";
        if (threadRepoId) {
          try {
            const { loadGithubConnection } = await import("@/lib/github/token.server");
            const loaded = await loadGithubConnection(threadRepoId, { workspaceId, userId });
            if (loaded) {
              const { listTree } = await import("@/lib/github/client.server");
              const tree = await listTree(loaded.token, {
                owner: loaded.connection.repo_owner,
                repo: loaded.connection.repo_name,
                branch: loaded.connection.default_branch,
              });
              const paths = tree.entries
                .filter((t) => t.type === "blob")
                .map((t) => t.path)
                .slice(0, 400);
              repoContext =
                `\n\nGITHUB REPOSITORY CONTEXT\n` +
                `The user selected the repository ${loaded.connection.repo_owner}/${loaded.connection.repo_name} ` +
                `(branch ${loaded.connection.default_branch}, deployment folder ${loaded.connection.base_path}) as the context ` +
                `for this conversation; its connection id is ${threadRepoId}.\n` +
                `When the user mentions a file or path, match it against this file list and read it with readRepoFile ` +
                `before answering. If they describe a file loosely, pick the closest match and say which file you read. ` +
                `Use browseRepo when you need the current list again, and saveDeploymentToRepo to commit generated code.\n` +
                `Files:\n${paths.join("\n")}`;
            }
          } catch (err) {
            console.error("[chat] repo context unavailable", err);
          }
        }

        // Long conversations stay fully stored; only what we send to the model
        // this turn is bounded, so the request never grows large enough to stall.
        // Rebuild the history from what is stored (never trust a client copy,
        // which can contain duplicates and grows without bound).
        const { data: rows, error: histErr } = await supabase
          .from("messages")
          .select("id, ai_message_id, role, parts")
          .eq("thread_id", threadId)
          .order("seq", { ascending: true });
        if (histErr) console.error("[chat] could not load stored history", histErr.message);
        let history: UIMessage[] = (rows ?? []).map((r) => ({
          id: (r.ai_message_id as string | null) ?? (r.id as string),
          role: r.role as UIMessage["role"],
          parts: (r.parts ?? []) as UIMessage["parts"],
        }));
        if (histErr || history.length === 0) history = incoming;
        else if (lastUser && !history.some((m) => m.id === lastUser.id)) history.push(lastUser);
        const messages = dedupeConsecutive(history);

        const threadSummary = thread as { context_summary?: string | null; summary_covered_count?: number | null };
        const prepared = prepareContext(messages as unknown as ContextMessage[], {
          summary: threadSummary.context_summary
            ? { text: threadSummary.context_summary, coveredCount: threadSummary.summary_covered_count ?? 0 }
            : null,
        });
        if (prepared.summarised > 0) {
          console.log(
            `[chat] context compacted: ${messages.length} messages -> ${prepared.messages.length} (${prepared.summarised} recapped, ~${prepared.chars} chars)`,
          );
        }

        const toolGuard = new ToolCallGuard();
        const systemPrompt = `${DATA_ENGINEER_SYSTEM_PROMPT}\n${PLATFORM_DOCTRINE}\n${ARTIFACT_FIDELITY}\n${VERIFIED_OBJECTS}${repoContext}\n\nHISTORY RECORDS\nLines in earlier messages that start with "[Earlier tool record" describe tool calls from previous turns. They are history only. To do anything now you must actually call the tool in this reply. Never write those records yourself.`;
        // Past tool calls go to the model as plain text records (see flattenForModel).
        const modelMessages = await convertToModelMessages(
          flattenForModel(prepared.messages) as unknown as UIMessage[],
        );

        const tools = guardTools({
            importPublicDataset: tool({
              description: "Download a dataset from a public internet HTTPS file URL into this workspace without a browser upload. Supports large files in durable 4 MiB parts. Call with url to start; if status is downloading, continue with the returned importId (progress changes). Paused imports retain progress; report the error, do not retry blindly. Complete means the entire original file is saved and datasetId is usable. Profiles are initial-record samples, not full quality assessments. This tool does not deploy or allocate cloud resources.",
              inputSchema: z.object({ url: z.string().url().optional(), name: z.string().max(180).optional(), description: z.string().max(2000).optional(), importId: z.string().uuid().optional(), downloadedBytes: z.number().nonnegative().optional() }),
              execute: async (input) => {
                const { importPublicDatasetFor } = await import("@/lib/public-dataset.server");
                return importPublicDatasetFor(supabase, userId, workspaceId, { ...input, threadId });
              },
            }),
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
                    workspace_id: workspaceId,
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
                    workspace_id: workspaceId,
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
            validateConnection: tool({
              description:
                "Preflight a cloud connection before a real load: verifies the stored credentials and performs a minimal signed request that creates, reads and deletes a temporary object in the target bucket/container. Always run this before executeLoad.",
              inputSchema: z.object({
                connectionId: z.string().uuid(),
                bucket: z.string().optional(),
                prefix: z.string().optional(),
                region: z.string().optional(),
              }),
              execute: async (input) => {
                const { data: conn } = await supabase
                  .from("cloud_connections")
                  .select("id, provider, region")
                  .eq("id", input.connectionId)
                  .maybeSingle();
                if (!conn) return { error: "Connection not found" };
                const { loadCredentials } = await import("@/lib/crypto/credentials.server");
                const cred = await loadCredentials(input.connectionId, { workspaceId });
                if (!cred) return { error: "No credentials stored for this connection." };
                const { preflightConnection } = await import("@/lib/cloud/preflight.server");
                try {
                  return await preflightConnection({
                    provider: conn.provider as "aws" | "gcp" | "azure",
                    credentials: cred,
                    target: { bucket: input.bucket, prefix: input.prefix, region: input.region || conn.region || undefined },
                  });
                } catch (err) {
                  const e = err as Error & { steps?: unknown };
                  return { ok: false, error: e.message, steps: e.steps ?? [] };
                }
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
                  workspaceId,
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
            listCatalog: tool({
              description:
                "List catalogued warehouse objects (bronze/silver/gold) and the lineage edges between them, for this user.",
              inputSchema: z.object({ layer: z.enum(["bronze", "silver", "gold"]).nullable().optional() }),
              execute: async ({ layer }) => {
                let q = supabase.from("catalog_objects").select("*").order("created_at", { ascending: false });
                if (layer) q = q.eq("layer", layer);
                const { data: objects } = await q;
                const { data: edges } = await supabase.from("lineage_edges").select("*");
                return { objects: objects ?? [], lineage: edges ?? [] };
              },
            }),
            createMedallionPipeline: tool({
              description:
                "Generate a bronze→silver→gold pipeline from a catalogued bronze object. Produces dialect-correct SQL for BigQuery, Athena or Synapse. Ask the user for de-dupe keys, gold dimensions and measures first.",
              inputSchema: z.object({
                bronzeObjectId: z.string().uuid(),
                name: z.string().optional(),
                dedupeKeys: z.array(z.string()).optional(),
                dimensions: z.array(z.string()).optional(),
                measures: z
                  .array(z.object({ column: z.string(), agg: z.enum(["sum", "avg", "min", "max", "count", "count_distinct"]) }))
                  .optional(),
                incrementalMode: z.enum(["full_refresh", "merge", "append"]).optional(),
                mergeKeys: z.array(z.string()).optional(),
                watermarkColumn: z.string().nullable().optional(),
                scheduleCron: z.string().nullable().optional(),
              }),
              execute: async (input) => {
                const { generatePipeline } = await import("@/lib/pipelines/runner.server");
                const res = await generatePipeline({ userId, workspaceId, threadId, ...input });
                return { pipelineId: res.id, name: res.name, provider: res.provider, steps: res.steps, url: `/pipelines/${res.id}` };
              },
            }),
            generateDeploymentPackage: tool({
              description:
                "After a successful live load (or for a generated pipeline), produce the complete Terraform project and provider CLI commands that deploy the tables and pipeline schedule. Returns the file list; point the user at the run or pipeline page to view and download them.",
              inputSchema: z.object({
                loadRunId: z.string().uuid().optional(),
                pipelineId: z.string().uuid().optional(),
              }),
              execute: async (input) => {
                if (!input.loadRunId && !input.pipelineId) return { error: "loadRunId or pipelineId is required" };
                try {
                  const { buildDeployPackageFor } = await import("@/lib/deploy/build.server");
                  const pkg = await buildDeployPackageFor(supabase, userId, workspaceId, input);
                  return {
                    provider: pkg.provider,
                    projectName: pkg.projectName,
                    scheduled: pkg.scheduled,
                    files: pkg.files.map((f) => f.filename),
                    url: input.loadRunId ? `/runs/${input.loadRunId}` : `/pipelines/${input.pipelineId}`,
                  };
                } catch (err) {
                  return { error: err instanceof Error ? err.message : String(err) };
                }
              },
            }),
            deployToProvider: tool({
              description:
                "Deploy the generated infrastructure directly into the user's own cloud account using their stored credentials (AWS CloudFormation stack, Azure ARM deployment, or native GCS/BigQuery calls). Requires the id of a cloud connection whose provider matches the run/pipeline. Returns the deployment status and created resources.",
              inputSchema: z.object({
                connectionId: z.string().uuid(),
                loadRunId: z.string().uuid().optional(),
                pipelineId: z.string().uuid().optional(),
              }),
              execute: async (input) => {
                if (!input.loadRunId && !input.pipelineId) return { error: "loadRunId or pipelineId is required" };
                try {
                  const { executeDeployment } = await import("@/lib/deploy/apply.server");
                  const res = await executeDeployment({
                    sb: supabase,
                    userId,
                    workspaceId: workspaceId as string,
                    connectionId: input.connectionId,
                    ...(input.loadRunId ? { loadRunId: input.loadRunId } : {}),
                    ...(input.pipelineId ? { pipelineId: input.pipelineId } : {}),
                  });
                  return { ...res, url: input.loadRunId ? `/runs/${input.loadRunId}` : `/pipelines/${input.pipelineId}` };
                } catch (err) {
                  return { error: err instanceof Error ? err.message : String(err) };
                }
              },
            }),
            listRepos: tool({
              description:
                "List the GitHub repositories connected to this workspace (shared plus the member's personal ones) with their connection ids, branch and deployment folder.",
              inputSchema: z.object({}),
              execute: async () => {
                const { data } = await supabase
                  .from("github_connections")
                  .select("id, label, repo_owner, repo_name, default_branch, base_path, scope, status");
                return { selected: threadRepoId, repos: data ?? [] };
              },
            }),
            browseRepo: tool({
              description:
                "List the files in a connected GitHub repository, optionally under a path prefix. Use to find the file a user is describing.",
              inputSchema: z.object({
                connectionId: z.string().uuid().optional(),
                path: z.string().max(300).optional(),
              }),
              execute: async (input) => {
                const id = input.connectionId ?? threadRepoId;
                if (!id) return { error: "No repository is selected for this conversation." };
                const { loadGithubConnection } = await import("@/lib/github/token.server");
                const loaded = await loadGithubConnection(id, { workspaceId, userId });
                if (!loaded) return { error: "That repository is not available, or it has no stored access token." };
                const { listTree } = await import("@/lib/github/client.server");
                const tree = await listTree(loaded.token, {
                  owner: loaded.connection.repo_owner,
                  repo: loaded.connection.repo_name,
                  branch: loaded.connection.default_branch,
                });
                const prefix = input.path?.replace(/^\/+|\/+$/g, "");
                const files = tree.entries
                  .filter((e) => e.type === "blob" && (!prefix || e.path.startsWith(prefix)))
                  .map((e) => ({ path: e.path, size: e.size }))
                  .slice(0, 500);
                return { repo: `${loaded.connection.repo_owner}/${loaded.connection.repo_name}`, files };
              },
            }),
            readRepoFile: tool({
              description: "Read the contents of one file from a connected GitHub repository.",
              inputSchema: z.object({ path: z.string().max(400), connectionId: z.string().uuid().optional() }),
              execute: async (input) => {
                const id = input.connectionId ?? threadRepoId;
                if (!id) return { error: "No repository is selected for this conversation." };
                const { loadGithubConnection } = await import("@/lib/github/token.server");
                const loaded = await loadGithubConnection(id, { workspaceId, userId });
                if (!loaded) return { error: "That repository is not available, or it has no stored access token." };
                const { readFile } = await import("@/lib/github/client.server");
                try {
                  const file = await readFile(
                    loaded.token,
                    {
                      owner: loaded.connection.repo_owner,
                      repo: loaded.connection.repo_name,
                      branch: loaded.connection.default_branch,
                    },
                    input.path.replace(/^\/+/, ""),
                  );
                  return { path: input.path, content: file.content.slice(0, 60000) };
                } catch (err) {
                  return { error: err instanceof Error ? err.message : String(err) };
                }
              },
            }),
            saveDeploymentToRepo: tool({
              description:
                "Commit the generated deployment code for a load run or pipeline into a connected GitHub repository. Choose terraform, yaml (cloud templates plus a GitHub Actions workflow) or both.",
              inputSchema: z.object({
                connectionId: z.string().uuid().optional(),
                loadRunId: z.string().uuid().optional(),
                pipelineId: z.string().uuid().optional(),
                format: z.enum(["terraform", "yaml", "both"]).optional(),
              }),
              execute: async (input) => {
                const id = input.connectionId ?? threadRepoId;
                if (!id) return { error: "No repository is selected for this conversation." };
                if (!input.loadRunId && !input.pipelineId) return { error: "loadRunId or pipelineId is required." };
                try {
                  const { pushDeployment } = await import("@/lib/github/sync.server");
                  return await pushDeployment({
                    sb: supabase,
                    userId,
                    workspaceId: workspaceId as string,
                    connectionId: id,
                    format: input.format ?? "terraform",
                    ...(input.loadRunId ? { loadRunId: input.loadRunId } : {}),
                    ...(input.pipelineId ? { pipelineId: input.pipelineId } : {}),
                  });
                } catch (err) {
                  return { error: err instanceof Error ? err.message : String(err) };
                }
              },
            }),
            checkAzureReadiness: tool({
              description:
                "Ask Azure itself whether every prerequisite for Delta is in place for one Azure connection (app registration, subscription, resource group, role assignment, resource providers, storage account, Key Vault, Synapse workspace). Run this before any Azure deployment.",
              inputSchema: z.object({ connectionId: z.string().uuid() }),
              execute: async ({ connectionId }) => {
                try {
                  const { loadCredentials } = await import("@/lib/crypto/credentials.server");
                  const cred = await loadCredentials(connectionId, { workspaceId, userId });
                  if (!cred) return { error: "No credentials stored for that Azure account yet.", verified: false };
                  const { checkAzureReadiness } = await import("@/lib/cloud/readiness.server");
                  const report = await checkAzureReadiness({ connectionId, credentials: cred });
                  return { ...report, verified: true };
                } catch (err) {
                  return { error: err instanceof Error ? err.message : String(err), verified: false };
                }
              },
            }),
            checkAwsReadiness: tool({
              description:
                "Ask AWS itself whether every prerequisite for Delta is in place for one AWS connection (access keys, caller identity, region, S3 permission, saved bucket, Glue catalog access, Athena, CloudFormation). Run this before any AWS deployment.",
              inputSchema: z.object({ connectionId: z.string().uuid() }),
              execute: async ({ connectionId }) => {
                try {
                  const { loadCredentials } = await import("@/lib/crypto/credentials.server");
                  const cred = await loadCredentials(connectionId, { workspaceId, userId });
                  if (!cred) return { error: "No credentials stored for that AWS account yet.", verified: false };
                  const { checkAwsReadiness } = await import("@/lib/cloud/readiness-aws.server");
                  const report = await checkAwsReadiness({ connectionId, credentials: cred });
                  return { ...report, verified: true };
                } catch (err) {
                  return { error: err instanceof Error ? err.message : String(err), verified: false };
                }
              },
            }),
            listCloudConnections: tool({
              description:
                "List the cloud provider set-ups available in this workspace (shared plus the member's personal ones), with their ids, providers and whether credentials are stored — use before deployToProvider.",
              inputSchema: z.object({}),
              execute: async () => {
                const { data } = await supabase
                  .from("cloud_connections")
                  .select("id, provider, label, region, scope, status");
                return { connections: data ?? [] };
              },
            }),
            runPipeline: tool({
              description: "Execute a generated pipeline's silver and gold steps in the warehouse and run its quality checks.",
              inputSchema: z.object({ pipelineId: z.string().uuid() }),
              execute: async ({ pipelineId }) => {
                const { runPipeline } = await import("@/lib/pipelines/runner.server");
                return runPipeline({ userId, workspaceId, pipelineId, trigger: "agent" });
              },
            }),
            addQualityCheck: tool({
              description:
                "Add a data-quality expectation to a pipeline (not_null, unique, accepted_range, row_count_min, freshness). Runs after each pipeline run.",
              inputSchema: z.object({
                pipelineId: z.string().uuid(),
                name: z.string(),
                kind: z.enum(["not_null", "unique", "accepted_range", "row_count_min", "freshness"]),
                columnName: z.string().nullable().optional(),
                config: z.record(z.string(), z.unknown()).optional(),
                severity: z.enum(["error", "warn"]).optional(),
              }),
              execute: async (input) => {
                const { data, error } = await supabase
                  .from("quality_checks")
                  .insert({
                    user_id: userId,
                    workspace_id: workspaceId,
                    pipeline_id: input.pipelineId,
                    name: input.name,
                    kind: input.kind,
                    column_name: input.columnName ?? null,
                    config: (input.config ?? {}) as Record<string, unknown>,
                    severity: input.severity ?? "error",
                  })
                  .select("id")
                  .single();
                if (error) return { error: error.message };
                return { checkId: data.id };
              },
            }),
            governanceReport: tool({
              description:
                "Summarise tracked cross-cloud spend by provider and category, plus storage/format/co-location optimization recommendations.",
              inputSchema: z.object({}),
              execute: async () => {
                const [{ data: objects }, { data: costs }] = await Promise.all([
                  supabase.from("catalog_objects").select("*"),
                  supabase.from("cost_records").select("provider, category, amount_usd, occurred_at"),
                ]);
                const { buildOptimizations } = await import("@/lib/governance");
                const rows = costs ?? [];
                const total = rows.reduce((a, r) => a + Number(r.amount_usd), 0);
                const byProvider: Record<string, number> = {};
                const byCategory: Record<string, number> = {};
                for (const r of rows) {
                  byProvider[r.provider] = (byProvider[r.provider] ?? 0) + Number(r.amount_usd);
                  byCategory[r.category] = (byCategory[r.category] ?? 0) + Number(r.amount_usd);
                }
                return {
                  total,
                  byProvider,
                  byCategory,
                  recommendations: buildOptimizations((objects ?? []) as never, rows as never),
                };
              },
            }),
          }, toolGuard, (m: string) => console.warn(m));

        const runModel = (msgs: ModelMessage[], extraSystem = "") =>
          streamText({
            model,
            system: systemPrompt + extraSystem,
            messages: msgs,
            stopWhen: stepCountIs(50),
            abortSignal: request.signal,
            experimental_transform: createLoopGuardTransform({
              userText: lastUser ? textOfParts(lastUser.parts) : "",
              onEcho: () => console.warn("[chat] reply echoed the prompt; stopped"),
              onDetect: (found: Repetition) =>
                console.warn(`[chat] repetition loop stopped after ${found.repeats} repeats of: ${found.phrase?.slice(0, 80)}`),
            }) as never,
            onError: ({ error }) => {
              const info = classifyError(error);
              console.error(`[chat] stream error${info.status ? ` (${info.status})` : ""}: ${info.message}`);
              void logAgentError({ userId, threadId, workspaceId, source: "chat.stream", message: info.message, detail: { status: info.status ?? null } });
            },
            tools,
          });

        const stepsHaveText = (steps: RawStep[]) => steps.some((s) => (s.text ?? "").trim().length > 0);
        const stepsHaveTools = (steps: RawStep[]) => steps.some((s) => (s.toolCalls ?? []).length > 0);

        const stream = createUIMessageStream({
          originalMessages: messages,
          execute: async ({ writer }) => {
            const first = runModel(modelMessages);
            writer.merge(first.toUIMessageStream({ sendFinish: false }));
            let steps = (await first.steps) as unknown as RawStep[];
            let parts = buildAssistantParts(steps);

            // A blank reply (no text at all, or tool calls with no answer after
            // them) is recovered once instead of leaving the chat silent.
            if (!stepsHaveText(steps) && !request.signal.aborted) {
              console.warn(`[chat] blank reply from model (tools used: ${stepsHaveTools(steps)}); recovering once`);
              const used = stepsHaveTools(steps);
              const followUp: ModelMessage[] = used
                ? [
                    ...modelMessages,
                    ...((await first.response).messages as ModelMessage[]),
                    { role: "user", content: "Using the tool results above, answer my previous message now in plain language." },
                  ]
                : modelMessages;
              const second = runModel(
                followUp,
                "\n\nYour previous attempt at this turn returned an empty reply. Answer the user's latest message directly now, in full sentences.",
              );
              writer.merge(second.toUIMessageStream({ sendStart: false, sendFinish: false }));
              const steps2 = (await second.steps) as unknown as RawStep[];
              parts = [...parts, ...buildAssistantParts(steps2)];
              steps = [...steps, ...steps2];
            }

            if (!stepsHaveText(steps) && !request.signal.aborted) {
              const notice =
                "I couldn't put together a reply to that just now. Nothing was changed. Please send the message again, or ask it a little differently.";
              const id = `notice-${Date.now()}`;
              writer.write({ type: "text-start", id });
              writer.write({ type: "text-delta", id, delta: notice });
              writer.write({ type: "text-end", id });
              parts = [...parts, { type: "text", text: notice }];
            }
            writer.write({ type: "finish" });
            await persistAssistant(parts, assistantMessageId);
          },
          onError: (error) => classifyError(error).message,
          onFinish: async ({ responseMessage }) => {
            // Fallback: if the in-stream save didn't run (e.g. the stream was
            // cut short), store what the user actually saw.
            await persistAssistant(responseMessage.parts as unknown[], responseMessage.id);
          },
        });

        return createUIMessageStreamResponse({ stream });
      },
    },
  },
});
