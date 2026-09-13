# Team workspaces + full deployment code generation

Two features:

1. **Team accounts / shared workspace** — datasets, pipelines, plans, runs, catalog and governance become shared within a team instead of private to one login.
2. **Deploy code generation after a live load** — once a load succeeds, Delta produces the complete Terraform project plus copy-paste cloud CLI commands for the chosen provider, covering both the tables and the pipeline schedule.

## 1. Team accounts and shared workspace

What you'll see:
- Every account gets a personal workspace automatically; nothing existing is lost.
- A **Team** page: workspace name, member list with roles (owner, admin, analyst, viewer), invite by email, change role, remove member.
- A workspace switcher in the top bar. All pages (Chat, Datasets, Plans, Runs, Catalog, Pipelines, Governance, Stress Lab) show the active workspace's data.
- Roles control actions: viewers read only; analysts create datasets, plans and pipelines and run them; admins also manage cloud sign-in details and members; owners can rename or delete the workspace.
- Cloud credentials stay server-side and encrypted, shared at the workspace level so the team can run loads without re-entering them; only admins and owners can add or replace them.
- Governance and audit history show which member did what.

Technical notes:
- New tables: `workspaces`, `workspace_members` (role enum), `workspace_invites`. Security-definer helpers `current_workspace_role(ws)` / `is_workspace_member(ws)` to avoid recursive policies.
- Add `workspace_id` to `datasets`, `threads`, `messages`, `architecture_plans`, `generated_artifacts`, `dataset_profiles`, `cloud_connections`, `cloud_credentials`, `load_runs`, `load_run_events`, `catalog_objects`, `lineage_edges`, `pipelines`, `pipeline_runs`, `quality_checks`, `quality_results`, `cost_records`, `audit_log`.
- Backfill migration: create one workspace per existing user (owner), stamp all their existing rows with it. `user_id` is retained as "created by".
- Rewrite RLS on those tables from `user_id = auth.uid()` to workspace membership, with write policies gated on role. GRANTs re-issued per rules.
- Server functions in `platform.functions.ts`, `datasets.functions.ts`, `loads.functions.ts`, `plans.functions.ts`, `threads.functions.ts` resolve the active workspace from a request header/cookie set by the switcher, validate membership, and stamp `workspace_id` on insert. Admin-client paths (`runner.server.ts`, `pipelines/runner.server.ts`, `conversation-archive.server.ts`) take `workspaceId` explicitly.
- Conversation archives move to `<workspaceId>/<threadId>.json` with fallback read of the old `<userId>/` path.
- Invites: token row + accept route `/invite/$token`; accepting adds membership.

## 2. Full Terraform + CLI deployment package

What you'll see:
- On a successful load run, a **Deploy this pipeline** panel on the run page with tabs: Terraform, CLI commands, README, and a "Download all" button.
- The same package is offered in chat right after a live load completes, and from any pipeline detail page.
- Terraform is a complete project (not a snippet): `main.tf`, `variables.tf`, `outputs.tf`, `versions.tf`, plus bronze/silver/gold tables, IAM/service identity, scheduling and the transformation SQL as managed resources.
- CLI commands are a runnable ordered script for the provider (`aws`/`gcloud`/`az`), including bucket creation, upload, catalog/table registration, query/job execution, and schedule creation, with real values from the run substituted in.

Technical notes:
- Extend `src/lib/artifacts.ts` with pure `buildTerraformProject(spec)` returning a file map and `buildCliScript(spec)`, driven by a spec that now includes silver/gold databases, pipeline steps, merge keys, watermark, cron schedule and IAM naming. Keeps the deterministic/pure shape so the regression snapshots cover them.
- Per provider: AWS (S3, Glue database + tables, Athena workgroup + named queries, EventBridge Scheduler, IAM role/policy), GCP (GCS, BigQuery datasets + tables, scheduled queries, service account + bindings), Azure (Storage account/container, Synapse serverless database + external tables, pipeline schedule, role assignments).
- New server function `generateDeploymentPackage({ loadRunId | pipelineId })` reads the run/pipeline, catalog columns and connection region, builds the file map, stores rows in `generated_artifacts`, and returns them for display and download (zip built client-side).
- Chat tool `generate_deployment_package` so the agent can offer it conversationally.
- Regression snapshots added for each provider's Terraform project and CLI script.

## Order of work

1. Workspace tables, backfill, RLS/GRANT migration.
2. Workspace resolution in server functions + admin paths.
3. Team page, switcher, invite/accept flow, role gating in the UI.
4. Deployment package generation (artifacts, server function, chat tool).
5. Run/pipeline deploy panel with download.
6. Typecheck, regression suite, authenticated end-to-end check.
