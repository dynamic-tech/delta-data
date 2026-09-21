# Make Delta really build in the cloud (Azure first), with honest status and diagrams

Today Delta genuinely lands the raw (bronze) data — a bucket/container plus a catalogued table — and on AWS it really runs the silver and gold steps through Athena. On Azure it stops after the container: the silver/gold SQL is only generated, and the chat keeps talking as if those tables exist. "Running a pipeline" today means Delta stepped through the plan, recorded results and, where it can, ran the SQL in your cloud; where it can't, nothing ran in your account.

Is the current state enough to demo? The analysis, planning, cost and code generation are demo-ready, and AWS is close to end-to-end. Azure is not: it would show a container and confident talk about tables that aren't there. This plan closes that gap.

## 1. Azure creates real objects and really runs the steps

Delta will provision and use, in your subscription:

- Storage account with hierarchical namespace, plus bronze / silver / gold containers
- Key Vault holding the connection details the pipeline needs
- Synapse workspace with its serverless SQL endpoint, linked to the storage account
- Synapse databases and external tables for each layer
- A Synapse pipeline per load, containing the silver/gold SQL as script activities, plus a schedule trigger when you set one
- Role assignments so the Synapse identity can read and write the storage

Running a pipeline on Azure then means Delta starts that Synapse pipeline run, follows it to completion or failure, and reports the run id, duration and any error from Azure itself. Verification reads the objects back from Azure and marks each one healthy, still creating, missing or failed.

AWS keeps its current path (S3, Glue, Athena) and gains the same verification and naming work, so it can follow immediately after Azure.

## 2. No more claiming things that don't exist

- Every object Delta reports comes from a record of what the cloud confirmed. Anything generated but not deployed is labelled "not created yet" in chat, on the run page and in the provider console.
- When a step genuinely can't run — missing permission, missing resource, quota — Delta stops that pipeline, says exactly what is missing and how to fix it, instead of carrying on.
- The agent's instructions and its tool results are changed so it can only speak about verified objects; unverified ones must be described as planned.

## 3. Azure prerequisites, documented and checked

A new "Azure readiness" page (and the same check offered in chat) lists everything Azure needs, why, and where to get it: subscription, resource group, app registration with client secret, the roles that registration needs, the resource providers to register, storage account, Key Vault, Synapse workspace and its managed identity permissions. Each item shows Present / Missing / No permission after Delta checks your account, with a copy-paste command for the ones you must do yourself and a one-click create for the ones Delta is allowed to make.

## 4. Globally unique names, guaranteed

Storage accounts, Key Vaults, Synapse workspaces and S3 buckets share a global namespace. Delta will generate names from your project plus a short workspace-derived suffix, check availability with the provider before creating anything, and retry with a new suffix on collision. The chosen names are stored with the pipeline so later runs and the generated code all use the same ones, and the name rules per resource type (length, allowed characters) are enforced up front.

## 5. Diagrams

- Architecture, lineage, pipeline and deployment diagrams appear on the plan, pipeline, catalog, run and console pages — not just in chat.
- Each diagram gets copy, download (image and diagram text) and zoom.
- An editable panel lets you change the diagram source and see it re-render live, then save it to the plan so it persists and comes back with the conversation.

## Technical notes

- `src/lib/cloud/naming.ts` (new, pure + tested): deterministic candidate names per resource type with workspace hash suffix and rule validation; availability probes (`Microsoft.Storage checkNameAvailability`, Key Vault availability, Synapse workspace check, S3 HEAD) in a `.server.ts` companion, with collision retry.
- `src/lib/deploy/templates.ts`: ARM template extended to storage account + three containers, Key Vault (RBAC, access policy for the SP), Synapse workspace + firewall rule + managed identity, role assignments (Storage Blob Data Contributor, Key Vault Secrets User). Deterministic; snapshots updated.
- `src/lib/deploy/apply.server.ts`: after the ARM deployment succeeds, create Synapse serverless databases/external tables and the Synapse pipeline + trigger over the Synapse REST API using the existing `azureToken` (scope swapped to `https://dev.azuresynapse.net/.default` for the dev endpoint). Resources recorded with real names.
- `src/lib/cloud/query.server.ts`: Azure branch replaced — `runSynapsePipeline` creates/updates a pipeline with script activities, `createRun`, polls `pipelineruns/{id}`, returns executed/failed with the Azure run id. Remove the "not executed" pretence.
- `src/lib/pipelines/runner.server.ts`: step logs gain `verified`, `externalRef`, `engine` and an explicit halt on non-retryable provider failure; `quality_checks` and `cost_records` only written for executed steps.
- New `src/lib/cloud/readiness.server.ts` + `readiness.functions.ts`: per-item Azure checks via ARM (`providers`, resource group, role assignments, vault, workspace) returning `{ item, status, fix, canAutoCreate }`; new route `src/routes/_authenticated/azure-readiness.tsx`, nav entry, and a `checkAzureReadiness` chat tool.
- `src/lib/system-prompt.ts` + `src/routes/api/chat.ts`: verified-objects contract, halt-on-blocker rule, and tool results carrying `verified: boolean`.
- Diagrams: extract `Mermaid` from `src/components/Markdown.tsx` into `src/components/Diagram.tsx` (copy / download SVG+PNG / zoom), add `DiagramEditor` panel saving to `architecture_plans.diagram` (migration adds the column), and render on plan/pipeline/catalog/run/console pages.
- Tests: naming rules + collision retry, ARM/Synapse template snapshots, readiness item mapping, verified-status propagation.

## Order of work

1. Naming module + availability probes.
2. Azure ARM expansion (storage, Key Vault, Synapse, roles) and verification read-back.
3. Synapse databases, external tables, pipeline + trigger, real run execution and polling.
4. Verified-vs-planned status through runner, chat, run page and console; halt on blockers.
5. Azure readiness page, checks and chat tool.
6. Diagram component, editor panel and page placements.
7. Same verification and naming applied to AWS; typecheck, tests, end-to-end Azure run.
