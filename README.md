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
