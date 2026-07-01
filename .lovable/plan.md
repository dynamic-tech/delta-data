# Data Engineering Expert Agent

A threaded chat agent that guides users from raw dataset → cleaned data → deployed pipeline in AWS/GCP/Azure, with architecture recommendations, cost estimates, and generated IaC.

## Stack

- TanStack Start + Lovable Cloud (Postgres, auth, storage)
- Lovable AI Gateway, default model `google/gemini-3-flash-preview` (reasoning-capable for tradeoff discussions)
- AI SDK `streamText` + `useChat`, tool-calling for profiling/costing/codegen
- DuckDB-WASM in the browser for fast local profiling of uploaded files (no upload cost until user commits)

## Data model (Lovable Cloud)

- `threads` — id, user_id, title, updated_at
- `messages` — id (uuid), thread_id, role, parts (jsonb UIMessage), created_at
- `datasets` — id, thread_id, source_type (upload/described/cloud), storage_path, size_bytes, row_count, column_count, sample_rows (jsonb)
- `dataset_profiles` — id, dataset_id, column_stats (jsonb: nulls, distinct, min/max/mean, inferred type, PII flags), quality_issues (jsonb), created_at
- `architecture_plans` — id, thread_id, cloud (aws/gcp/azure), pattern (star/snowflake/medallion/lakehouse), tier (simple/standard/enterprise), diagram_md, rationale, monthly_cost_estimate (jsonb breakdown)
- `generated_artifacts` — id, plan_id, kind (sql_ddl/dbt/terraform/cloudformation/bicep/airflow_dag), filename, content
- `cloud_connections` — id, user_id, provider, label, credential_secret_name, status
- `load_runs` — id, plan_id, connection_id, status, started_at, finished_at, log_url

Storage bucket `datasets` (private) for uploaded CSV/JSON/Parquet.

RLS: everything scoped to `auth.uid()`; separate `user_roles` table + `has_role` for future admin.

## Routes

- `/auth` — sign-in/up (email + Google)
- `/` (public) — landing explaining agent
- `/_authenticated/chat` — redirects to newest thread or creates one
- `/_authenticated/chat/$threadId` — main chat surface
- `/_authenticated/datasets/$datasetId` — detailed profile / quality report view
- `/_authenticated/plans/$planId` — architecture plan, diagrams, cost table, downloadable artifacts
- `/_authenticated/connections` — manage cloud credentials
- `/api/chat` — streaming AI SDK route

## Agent capabilities (server-side tools)

The system prompt encodes expertise in star/snowflake schemas, medallion (bronze/silver/gold), lakehouse patterns, and cross-cloud tradeoffs, plus a Socratic questioning style that probes: latency needs, freshness (batch/streaming), query patterns, budget, team skills, compliance. It must push back with reasoned counter-arguments when the user pivots.

Tools registered on the chat route (`stopWhen: stepCountIs(50)`):
- `profileDataset({ datasetId })` — reads sample_rows + column_stats, returns quality summary + cleaning proposals (no distortion: flags rather than auto-transforms outliers/dupes/nulls; explains impact of each proposed cleaning step)
- `proposeCleaningPlan({ datasetId, choices })` — deterministic SQL/pandas-style transform list with before/after row counts
- `recommendArchitecture({ datasetId, requirements })` — outputs 2–3 ranked options across chosen cloud(s) with pattern (star/snowflake/medallion/lakehouse), services, and rationale
- `estimateCost({ planId })` — per-service monthly cost using a built-in pricing table (storage $/GB, compute $/hr, query $/TB) parameterized by dataset size and access pattern; returns AWS/GCP/Azure comparison
- `generateArtifacts({ planId, kinds })` — emits SQL DDL, dbt project skeleton, Terraform/Bicep, and Airflow/Composer/Data Factory DAG
- `executeLoad({ planId, connectionId })` — provisions and runs; see execution model below

Client-side: DuckDB-WASM tool `profileUploadedFile` runs before any server call so a 500MB CSV is summarized locally; only the profile + a small sample is sent to the model.

## Execution model ("Execute the load")

Real cross-cloud provisioning from a browser agent is a heavy build. Approach:
1. User adds a cloud connection at `/connections` — stored via `add_secret` (AWS access key/secret, GCP service account JSON, Azure service principal).
2. `executeLoad` server function validates credentials, then runs provider SDKs (`@aws-sdk/*`, `@google-cloud/*`, `@azure/*`) inside the server function to: create bucket/container, upload cleaned dataset from Lovable Cloud storage, create warehouse resources (Redshift/BigQuery/Synapse dataset), run generated DDL, kick off initial load job.
3. Progress streamed back to the chat via `load_runs` polling + realtime subscription.
4. Terraform/Bicep artifacts remain the "portable" path for anything the SDK route can't cover (VPC, IAM at scale) — the agent tells the user which parts are SDK-provisioned vs IaC-only.

## UI

- AI Elements chat composition, markdown rendering, tool-call activity cards ("Profiling dataset…", "Estimating cost…") that expand to show tool output
- Left thread sidebar (collapsible) with new-thread button
- Right-side context panel that surfaces the active dataset, current plan, and cost comparison table while chatting
- File upload dropzone in composer; describe-in-chat and connect-cloud-source are alternate entry points offered by the agent's first questions
- Cost estimates rendered as a comparison table + stacked bar chart (recharts)
- Architecture diagrams rendered as Mermaid

## Design direction

Dark, technical, "control plane" feel. Deep slate background (#0B1220), electric cyan primary (#22D3EE), amber accent (#F59E0B) for cost/warning highlights. JetBrains Mono for code/diagrams, Inter for UI. Dense but readable — data-tool aesthetic, not marketing gradient.

## Build phases

1. Enable Lovable Cloud, migrations (tables + RLS + grants + storage bucket), auth pages, `_authenticated` gate
2. Threaded chat shell (`/chat/$threadId`), `/api/chat` streaming route, message persistence in `onFinish`, thread sidebar
3. System prompt + expert persona + Socratic questioning; DuckDB-WASM local profiling; upload flow → `datasets` + `dataset_profiles`
4. Tools: `profileDataset`, `proposeCleaningPlan`, `recommendArchitecture`, `estimateCost`, `generateArtifacts`; plan/dataset detail routes; Mermaid + recharts
5. Cloud connections page + secret storage; `executeLoad` with AWS/GCP/Azure SDK provisioning + progress streaming
6. Polish: markdown rendering, tool activity cards, sign-out hygiene, error boundaries on every route

## Notes / open items

- Pricing tables are approximations refreshed manually; agent states this to the user when quoting costs
- "Execute the load" for enterprise-grade networking (VPC peering, private endpoints) is delivered as IaC only — surfaced honestly in the plan
- Google OAuth uses the Lovable broker; email/password also enabled
