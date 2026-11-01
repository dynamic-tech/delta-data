# Data Navigator

I want to build an agent that is capable of being an expert data engineer and analyst.  It should understand the patterns of star and snowflake schemas, medallion layers (bronze, silver, gold), data lake warehouses, and the ability to scale from simple to highly complex architectures across any cloud (AWS, GCP, Azure).  When the agent is presented with a dataset, it should be able to assess data quality and consistency, clean data - without distorting data representation, and based on the user's answers or preferences, present a clean, directional plan to load their data into the preferred cloud location.  It should be able to assess cost and provide cost estimations across all solutions provided based on the size of the dataset and the chosen provider.  It should ask direct questions to guide the user into understanding their needs clearly, even if the user is unsure of their decisions.  The user should also be able to counter decisions with reasonable requests to help them understand the best direction of their needs.

This project was built with [Lovable](https://lovable.dev).

**Live app**: https://delta-data.lovable.app

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/1aee98ce-0d05-42ff-9f46-d0277c2482b8).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```

### Dependency Security

Use `npm ci` to reproduce the reviewed lockfile. Run `npm audit` and
`npm audit --omit=dev` after dependency changes, followed by tests, TypeScript
and a production build. Do not use `npm audit fix --force` blindly: npm can
suggest incompatible tooling downgrades as vulnerability fixes.

Security overrides are deliberately scoped: Mermaid uses patched KaTeX 0.18,
and Drizzle's legacy `@esbuild-kit/core-utils` uses patched esbuild 0.25.
Recheck diagram/math rendering and Drizzle config/migration loading when
changing these overrides; remove them when upstream ranges include the fixes.
The direct Zod dependency uses patched Zod 4.

The reviewed dependency tree on 2026-11-01 has no production audit findings.
The full audit still reports 14 moderate entries, all tracing to the same
[Minimatch development-tool advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249)
through ESLint and typescript-eslint. The patched Minimatch 11 API is not a
drop-in replacement for every installed caller; keep lint configuration/globs
trusted and update the owning tooling when compatible upstream fixes land.

## Azure Deployment

The direct Azure path provisions ADLS Gen2 storage, a Synapse workspace and
storage RBAC, lands the uploaded CSV, creates a bronze view, and runs silver/gold
transformations through Synapse Script activities. Final probe activities read
the views before the deployment is considered complete. A long ARM deployment
can be resumed using **Refresh status**; a successful ARM deployment alone is
not a successful dataset deployment.

### Prerequisites

- Use an existing, enabled subscription and resource group in the connection's
	pinned Microsoft Entra tenant.
- Grant the deploying service principal **Contributor** and **Role Based Access
	Control Administrator** at the resource-group scope, or equivalent custom
	permissions. Contributor alone cannot create the required role assignments.
- Register **Microsoft.Storage**, **Microsoft.Synapse** and, if used,
	**Microsoft.KeyVault** in the subscription.
- Use a dedicated app-managed Synapse workspace. Deployment configures its
	managed identity as the workspace's Entra SQL administrator so Script
	activities can create databases and views. Do not adopt a shared workspace
	whose existing SQL administrator must be preserved.
- For an existing workspace, the deploying app also needs suitable **Synapse
	RBAC** to publish artifacts, execute pipelines and use the workspace identity.
	Azure RBAC, Synapse RBAC, SQL permissions and storage data permissions are
	separate authorization systems.
- Existing storage must have hierarchical namespace enabled. ARM cannot convert
	a non-HNS account or move an existing account to another region.
- Storage access currently uses Shared Key. Supply a key, or allow the service
	principal to call `Microsoft.Storage/storageAccounts/listKeys/action`.
	Accounts that disable Shared Key require a future OAuth data-plane path.

### Limits And Security

- This path supports uploaded UTF-8 CSV with a header and profiled columns in
	file order. Non-CSV sources must be converted first.
- The warehouse is **Synapse serverless SQL**. Silver/gold objects are repeatable
	views, not materialized SQL tables. `SELECT INTO`, `INSERT`, `UPDATE` and
	`MERGE` are not serverless write operations. Materialized or incremental
	processing requires a separate Spark, CETAS or dedicated-pool implementation.
- Synapse schedules currently support a fixed minute/hour with daily or numeric
	weekly days, such as `0 6 * * *` or `0 6 * * 1,5`. Other cron expressions are
	rejected rather than silently rescheduled.
- Direct deployments generate an in-memory SQL bootstrap password unless one is
	supplied. ARM declares it as `securestring`; it is not placed in generated
	files or the deployment checkpoint. Terraform requires a sensitive
	`sql_admin_password` input. GitHub Actions requires the
	`AZURE_SQL_ADMIN_PASSWORD` repository secret (at least 16 characters).
- The current template enables public Synapse networking and a broad firewall
	rule so the hosted app can connect. Restrict networking and administrator
	permissions before using this footprint for sensitive production data.
- Refresh provides request-driven recovery, not a durable background worker.
	Deployment credentials must remain valid while provisioning and finalization
	run. Azure authorization propagation, policy, networking and quotas still need
	to be checked in the actual target subscription.

### Verification

Run `npm test`, `npx tsc --noEmit` and `npm run build` locally. A live acceptance
test should upload a small CSV, deploy it, confirm a successful Synapse pipeline
run and query bronze/silver/gold views in Synapse Studio. Repeat against an
existing HNS account, redeploy the same pipeline, and exercise **Refresh status**
when ARM takes longer than the initial polling window. These local tests do not
replace a real deployment in an authorized Azure test subscription.

### References

- [Microsoft: ARM asynchronous operations](https://learn.microsoft.com/en-us/azure/azure-resource-manager/management/async-operations)
- [Microsoft: scoped extension resources and RBAC](https://learn.microsoft.com/en-us/azure/azure-resource-manager/templates/scope-extension-resources)
- [Microsoft: Synapse workspace resource](https://learn.microsoft.com/en-us/azure/templates/microsoft.synapse/2021-06-01/workspaces)
- [Microsoft: Synapse Entra SQL administrator resource](https://learn.microsoft.com/en-us/azure/templates/microsoft.synapse/2021-06-01/workspaces/administrators)
- [Microsoft: SQL linked-service authentication](https://learn.microsoft.com/en-us/azure/data-factory/connector-azure-sql-database)
- [Microsoft: Synapse RBAC](https://learn.microsoft.com/en-us/azure/synapse-analytics/security/synapse-workspace-synapse-rbac)
- [Microsoft: serverless SQL feature support](https://learn.microsoft.com/en-us/azure/synapse-analytics/sql/overview-features)
- [Azure open-source Synapse quickstart](https://github.com/Azure/azure-quickstart-templates/tree/master/quickstarts/microsoft.synapse/synapse-poc)
- [Open-source AzureRM provider: Synapse SQL administrator](https://github.com/hashicorp/terraform-provider-azurerm/blob/main/website/docs/r/synapse_workspace_aad_admin.html.markdown)

## Amazon Web Services Deployment

The direct path provisions S3, Glue catalog databases and an Athena workgroup,
lands the uploaded CSV, and executes silver/gold transformations in order.
Bronze stores raw strings with OpenCSVSerde; silver/gold are repeatable Athena
views, not writable Iceberg tables. Read probes must succeed before completion.
Existing readable buckets and catalog objects are reused without importing them
into CloudFormation. Previously stack-owned objects remain stack-owned.

### Prerequisites And Limits

- Use an AWS access key/secret, optionally with a temporary session token. The
	identity needs S3 bucket/object access, Glue database/table read and write,
	Athena workgroup/query access, and CloudFormation create/update/read access.
	Refresh and queries need credentials that remain valid throughout execution.
- Scheduled deployments additionally require IAM role/policy creation,
	`iam:PassRole`, Step Functions and EventBridge Scheduler permissions. Generated
	CloudFormation execution roles scope access to the selected bucket, catalog
	databases and workgroup. Lake Formation grants and customer-managed KMS keys
	require additional permissions; resource existence alone does not grant data
	access. Terraform's IAM footprint is broader and should be narrowed for
	production.
- Use a standard AWS regional endpoint and a bucket in the selected region.
	Dotted S3 names use path-style HTTPS. Wrong-region and unreadable-resource
	responses stop deployment instead of being mistaken for missing resources.
- Sources must be UTF-8, comma-delimited CSV with a header and the profiled
	columns in file order. Embedded newlines in quoted fields are rejected because
	OpenCSVSerde cannot read them. Raw bytes are retained; typed casts occur in
	silver views. Incremental MERGE/INSERT needs a separately provisioned writable
	format such as Iceberg and is not supported by this CSV/view path.
- A fixed UTC daily or numeric-weekday cron is supported, such as `0 6 * * *`
	or `30 8 * * 1,5`. Unsupported cron is rejected. EventBridge Scheduler starts a
	Standard Step Functions workflow whose Athena `.sync` tasks execute the full
	sequence and read probes. It processes files already in S3; it does not poll
	an external source or re-download uploads from Delta.
- **Refresh status** resumes landing and transformations after a long
	CloudFormation operation, or reclaims an abandoned finalization after its
	lease expires. A completed stack cannot override a failed data setup.

## Google Cloud Deployment

The direct path lands CSV in Cloud Storage, loads a typed, materialized bronze
BigQuery table, then runs silver/gold SQL in order. BigQuery jobs are successful
only when `DONE` has no `errorResult`. Stable deployment-scoped job IDs allow
transient retries and Refresh to resume the same jobs. Read probes verify the
resulting tables. A still-running job remains pending rather than being reported
as loaded or failed.

### Prerequisites And Limits

- Supply a service-account JSON key and the target project ID. Enable Cloud
	Storage and BigQuery APIs. The execution identity needs bucket creation/read
	and object access, `roles/bigquery.jobUser`, and suitable BigQuery dataset and
	table creation/read/write permissions, commonly `roles/bigquery.dataEditor`.
	Organization policies, billing, quotas and network perimeters still apply.
- This path conservatively requires the bucket and every BigQuery dataset to
	have the same location, either `US`, `EU`, or a regional location. Google also
	supports some other bucket/dataset colocation combinations; those are not
	currently accepted. Existing dataset locations cannot be changed.
- Sources must be UTF-8, comma-delimited CSV with a header and profiled columns
	in file order. Quoted newlines are supported. The profile's types must be
	compatible with the data; malformed numeric/date values fail the load rather
	than being silently discarded. Bronze loads use `WRITE_TRUNCATE`.
- Schedules use BigQuery Data Transfer's `scheduled_query`, with one SQL script
	that reloads bronze from GCS and executes every transformation sequentially.
	Daily/weekly UTC cron support matches the AWS path. Scripts containing DDL
	do not set scheduled-query destination-table or write-preference parameters.
- Enable `bigquerydatatransfer.googleapis.com` for schedules. The deploying
	identity needs transfer-config create/list/update/read and
	`iam.serviceAccounts.actAs` on the execution service account. Grant the Data
	Transfer service agent
	`service-PROJECT_NUMBER@gcp-sa-bigquerydatatransfer.iam.gserviceaccount.com`
	`roles/iam.serviceAccountTokenCreator` on that account when required. The
	execution account needs BigQuery job/data permissions and GCS object access.
	Schedule permission failures fail deployment; they are not skipped.

## Generated Packages And Verification

- Choose one infrastructure owner. When adopting existing resources into
	Terraform, import them into state first; Terraform cannot recreate a bucket,
	dataset or catalog object created by a live load. Do not put the same schedule
	under both Terraform and CloudFormation control. Use dedicated Delta stacks
	and do not repurpose their logical database identifiers for unrelated objects.
- Terraform requires a local `source_file`. AWS's initial execution also needs
	AWS CLI and Bash authenticated to the same identity as the provider. Google
	Terraform creates a runner account and, for schedules, the Data Transfer
	service identity and its token-creator grant. Initial jobs run in order; a
	source/schema/SQL revision causes all dependent jobs to rerun.
- Generated CLI scripts require Bash, provider CLIs, `jq`, and Google schedules
	also require `curl` and `PIPELINE_SERVICE_ACCOUNT`. Provide the original CSV
	locally or set `SOURCE_FILE`. SQL and auxiliary JSON are bundled; uploaded
	private datasets are not. GitHub Actions downloads the already-landed source
	before running the same script. Google Actions additionally needs
	`GCP_PIPELINE_SERVICE_ACCOUNT` for scheduled runs. Prefer federated identities
	over long-lived keys when hardening these generated workflows.
- Recovery is request-driven, not a durable background worker. Status has a
	one-hour verification window and abandoned-finalization leases. Queries have
	bounded waiting; Refresh resumes pending BigQuery jobs using their original
	IDs. Removing a Google cron from pipeline metadata does not automatically
	delete a previously created Data Transfer config; disable/delete it explicitly.

Run `npm test`, `npx tsc --noEmit`, and `npm run build`. With Terraform installed,
the optional isolated provider-schema gate is:

```sh
TERRAFORM_BIN="$(command -v terraform)" TERRAFORM_VALIDATE=1 npx vitest run src/tests/deploy.test.ts -t 'parses generated AWS'
```

Live acceptance must still be performed in authorized test accounts: upload a
small CSV with quoted values, empty cells, numeric/date fields; deploy each
provider; query bronze/silver/gold; redeploy against the existing resources;
exercise Refresh during provisioning and pending jobs; and confirm an actual
scheduled run completes with its execution identity. Test permission denial,
wrong location and malformed input. Local mocks and Terraform validation do not
prove provider acceptance or live IAM/network access. Query, storage, workflow
and scheduled refreshes incur provider charges.

### AWS And Google References

- [AWS: Athena views](https://docs.aws.amazon.com/athena/latest/ug/create-view.html)
- [AWS: OpenCSVSerde limitations](https://docs.aws.amazon.com/athena/latest/ug/csv-serde.html)
- [AWS: existing CloudFormation resources and import](https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/resource-import-existing-stack.html)
- [AWS: Step Functions Athena integration and IAM](https://docs.aws.amazon.com/step-functions/latest/dg/connect-athena.html)
- [Open-source aws4fetch signing and retry library](https://github.com/mhart/aws4fetch)
- [Google: running and checking BigQuery jobs](https://docs.cloud.google.com/bigquery/docs/running-jobs)
- [Google: loading CSV from Cloud Storage](https://docs.cloud.google.com/bigquery/docs/loading-data-cloud-storage-csv)
- [Google: scheduled queries and service accounts](https://docs.cloud.google.com/bigquery/docs/scheduling-queries)
- [Google: SQL LOAD DATA](https://docs.cloud.google.com/bigquery/docs/reference/standard-sql/load-statements)
- [Google open-source CSV load sample](https://github.com/googleapis/nodejs-bigquery/blob/main/samples/loadCSVFromGCS.js)
- [Google open-source scheduled-query sample](https://github.com/GoogleCloudPlatform/java-docs-samples/blob/main/bigquery/bigquerydatatransfer/snippets/src/main/java/com/example/bigquerydatatransfer/CreateScheduledQuery.java)
- [Open-source Google Terraform job implementation](https://github.com/hashicorp/terraform-provider-google/blob/v5.45.0/google/services/bigquery/resource_bigquery_job.go)
