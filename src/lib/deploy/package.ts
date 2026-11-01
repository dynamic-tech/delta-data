/**
 * Deterministic, complete deployment-code generation.
 *
 * Given the real values from a finished live load (and optionally a generated
 * medallion pipeline), these pure functions emit a full Terraform project plus
 * a runnable provider CLI script. Pure so the regression suite can diff output
 * byte-for-byte.
 */
import type { Col } from "@/lib/pipelines/sql";
import { buildYamlProject as buildYamlFiles } from "./yaml";
import { defaultSynapseWorkspace, synapseArtifactFiles, synapsePipelineName, synapsePublishCommands } from "@/lib/cloud/synapse-defs";

export type DeployStep = {
  id: string;
  layer: string;
  name: string;
  target: { database: string; table: string };
  sql: string;
};

export type DeploySpec = {
  provider: "aws" | "gcp" | "azure";
  projectName: string;
  region: string;
  bucket: string;
  prefix: string;
  bronze: { database: string; table: string };
  silver?: { database: string; table: string } | null;
  gold?: { database: string; table: string } | null;
  columns: Col[];
  steps: DeployStep[];
  scheduleCron?: string | null;
  mergeKeys?: string[];
  watermarkColumn?: string | null;
  sourceFile?: string | null;
  gcpProjectId?: string | null;
  azureAccount?: string | null;
  azureResourceGroup?: string | null;
  azureKeyVault?: string | null;
  azureSynapseWorkspace?: string | null;
};

export type DeployFile = { filename: string; content: string };

const GLUE_TYPE: Record<string, string> = {
  string: "string",
  integer: "bigint",
  float: "double",
  boolean: "boolean",
  timestamp: "timestamp",
  date: "date",
};

const BQ_TYPE: Record<string, string> = {
  string: "STRING",
  integer: "INT64",
  float: "FLOAT64",
  boolean: "BOOL",
  timestamp: "TIMESTAMP",
  date: "DATE",
};

const TSQL_TYPE: Record<string, string> = {
  string: "nvarchar(4000)",
  integer: "bigint",
  float: "float",
  boolean: "bit",
  timestamp: "datetime2",
  date: "date",
};

function slug(v: string) {
  return v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function cronToGcpSchedule(cron: string) {
  return cron;
}

/** Convert a 5-field cron to an EventBridge/Azure-friendly expression. */
function cronToAwsSchedule(cron: string) {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return "rate(1 day)";
  const [min, hour, dom, mon, dow] = parts;
  // EventBridge requires "?" in one of day-of-month / day-of-week.
  const day = dom === "*" && dow !== "*" ? "?" : dom;
  const week = dow === "*" ? "?" : dow;
  return `cron(${min} ${hour} ${day} ${mon} ${week} *)`;
}

function stepSqlFiles(spec: DeploySpec): DeployFile[] {
  return spec.steps.map((s) => ({
    filename: `sql/${s.id}_${s.target.table}.sql`,
    content: `-- ${s.name}\n-- target: ${s.target.database}.${s.target.table}\n${s.sql.trim()}\n`,
  }));
}

/* --------------------------------- Terraform -------------------------------- */

function awsTerraform(spec: DeploySpec): DeployFile[] {
  const name = slug(spec.projectName);
  const cols = spec.columns
    .map((c) => `    columns {\n      name = "${c.name}"\n      type = "${GLUE_TYPE[c.type] ?? "string"}"\n    }`)
    .join("\n");
  const schedule = spec.scheduleCron ? cronToAwsSchedule(spec.scheduleCron) : null;

  const main = `locals {
  lake_bucket = var.bucket_name
  bronze_db   = var.bronze_database
  silver_db   = var.silver_database
  gold_db     = var.gold_database
}

resource "aws_s3_bucket" "lake" {
  bucket = local.lake_bucket
}

resource "aws_s3_bucket_versioning" "lake" {
  bucket = aws_s3_bucket.lake.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "lake" {
  bucket = aws_s3_bucket.lake.id
  rule {
    apply_server_side_encryption_by_default { sse_algorithm = "AES256" }
  }
}

resource "aws_s3_bucket_public_access_block" "lake" {
  bucket                  = aws_s3_bucket.lake.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_glue_catalog_database" "bronze" { name = local.bronze_db }
resource "aws_glue_catalog_database" "silver" { name = local.silver_db }
resource "aws_glue_catalog_database" "gold"   { name = local.gold_db }

resource "aws_glue_catalog_table" "bronze" {
  name          = "${spec.bronze.table}"
  database_name = aws_glue_catalog_database.bronze.name
  table_type    = "EXTERNAL_TABLE"

  parameters = {
    classification    = "csv"
    "skip.header.line.count" = "1"
  }

  storage_descriptor {
    location      = "s3://\${local.lake_bucket}/${spec.prefix}/${spec.bronze.table}/"
    input_format  = "org.apache.hadoop.mapred.TextInputFormat"
    output_format = "org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat"

    ser_de_info {
      serialization_library = "org.apache.hadoop.hive.serde2.OpenCSVSerde"
      parameters = { separatorChar = "," }
    }

${cols}
  }
}

resource "aws_athena_workgroup" "delta" {
  name = "${name}-wg"
  configuration {
    result_configuration { output_location = "s3://\${local.lake_bucket}/athena-results/" }
  }
}

resource "aws_iam_role" "pipeline" {
  name = "${name}-pipeline"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Principal = { Service = ["scheduler.amazonaws.com", "glue.amazonaws.com"] }
      Action = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "pipeline" {
  role = aws_iam_role.pipeline.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["s3:GetObject", "s3:PutObject", "s3:ListBucket", "s3:DeleteObject"]
        Resource = [aws_s3_bucket.lake.arn, "\${aws_s3_bucket.lake.arn}/*"]
      },
      {
        Effect = "Allow"
        Action = ["athena:StartQueryExecution", "athena:GetQueryExecution", "athena:GetQueryResults"]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = ["glue:Get*", "glue:CreateTable", "glue:UpdateTable", "glue:CreateDatabase"]
        Resource = "*"
      }
    ]
  })
}
${
  schedule
    ? `
resource "aws_scheduler_schedule" "pipeline" {
  name                = "${name}-schedule"
  schedule_expression = "${schedule}"
  flexible_time_window { mode = "OFF" }

  target {
    arn      = "arn:aws:scheduler:::aws-sdk:athena:startQueryExecution"
    role_arn = aws_iam_role.pipeline.arn
    input = jsonencode({
      QueryString = file("\${path.module}/sql/${spec.steps[0]?.id ?? "silver"}_${spec.steps[0]?.target.table ?? spec.bronze.table}.sql")
      WorkGroup   = aws_athena_workgroup.delta.name
      QueryExecutionContext = { Database = local.silver_db }
      ResultConfiguration = { OutputLocation = "s3://\${local.lake_bucket}/athena-results/" }
    })
  }
}
`
    : ""
}`;

  return [
    {
      filename: "versions.tf",
      content: `terraform {
  required_version = ">= 1.5.0"
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

provider "aws" {
  region = var.region
}
`,
    },
    {
      filename: "variables.tf",
      content: `variable "region" {
  type    = string
  default = "${spec.region}"
}

variable "bucket_name" {
  type    = string
  default = "${spec.bucket}"
}

variable "bronze_database" {
  type    = string
  default = "${spec.bronze.database}"
}

variable "silver_database" {
  type    = string
  default = "${spec.silver?.database ?? spec.bronze.database.replace(/bronze/i, "silver")}"
}

variable "gold_database" {
  type    = string
  default = "${spec.gold?.database ?? spec.bronze.database.replace(/bronze/i, "gold")}"
}
`,
    },
    { filename: "main.tf", content: main },
    {
      filename: "outputs.tf",
      content: `output "lake_bucket" { value = aws_s3_bucket.lake.bucket }
output "bronze_table" { value = "\${aws_glue_catalog_database.bronze.name}.\${aws_glue_catalog_table.bronze.name}" }
output "athena_workgroup" { value = aws_athena_workgroup.delta.name }
output "pipeline_role_arn" { value = aws_iam_role.pipeline.arn }
`,
    },
  ];
}

function gcpTerraform(spec: DeploySpec): DeployFile[] {
  const name = slug(spec.projectName);
  const schema = JSON.stringify(
    spec.columns.map((c) => ({ name: c.name, type: BQ_TYPE[c.type] ?? "STRING", mode: "NULLABLE" })),
    null,
    2,
  );
  const main = `resource "google_storage_bucket" "lake" {
  name                        = var.bucket_name
  location                    = upper(var.region)
  uniform_bucket_level_access = true
  versioning { enabled = true }
}

resource "google_bigquery_dataset" "bronze" {
  dataset_id = var.bronze_database
  location   = upper(var.region)
}

resource "google_bigquery_dataset" "silver" {
  dataset_id = var.silver_database
  location   = upper(var.region)
}

resource "google_bigquery_dataset" "gold" {
  dataset_id = var.gold_database
  location   = upper(var.region)
}

resource "google_bigquery_table" "bronze" {
  dataset_id          = google_bigquery_dataset.bronze.dataset_id
  table_id            = "${spec.bronze.table}"
  deletion_protection = false

  external_data_configuration {
    autodetect    = false
    source_format = "CSV"
    source_uris   = ["gs://\${var.bucket_name}/${spec.prefix}/${spec.bronze.table}/*"]
    csv_options {
      quote             = "\\""
      skip_leading_rows = 1
    }
    schema = file("\${path.module}/schema/${spec.bronze.table}.json")
  }
}

resource "google_service_account" "pipeline" {
  account_id   = "${name}-pipeline"
  display_name = "Delta pipeline runner"
}

resource "google_project_iam_member" "bq" {
  project = var.project_id
  role    = "roles/bigquery.jobUser"
  member  = "serviceAccount:\${google_service_account.pipeline.email}"
}

resource "google_project_iam_member" "bq_editor" {
  project = var.project_id
  role    = "roles/bigquery.dataEditor"
  member  = "serviceAccount:\${google_service_account.pipeline.email}"
}

resource "google_storage_bucket_iam_member" "lake" {
  bucket = google_storage_bucket.lake.name
  role   = "roles/storage.objectAdmin"
  member = "serviceAccount:\${google_service_account.pipeline.email}"
}
${spec.steps
  .map(
    (s, i) => `
resource "google_bigquery_job" "${s.id}" {
  job_id   = "${name}-${s.id}-\${formatdate("YYYYMMDDhhmmss", timestamp())}"
  location = upper(var.region)

  query {
    query              = file("\${path.module}/sql/${s.id}_${s.target.table}.sql")
    create_disposition = "CREATE_IF_NEEDED"
    write_disposition  = "${i === 0 ? "WRITE_TRUNCATE" : "WRITE_TRUNCATE"}"
    priority           = "INTERACTIVE"
  }
}
`,
  )
  .join("")}${
    spec.scheduleCron
      ? `
resource "google_bigquery_data_transfer_config" "scheduled" {
  display_name           = "${name}-scheduled"
  location               = upper(var.region)
  data_source_id         = "scheduled_query"
  schedule               = "${cronToGcpSchedule(spec.scheduleCron)}"
  destination_dataset_id = google_bigquery_dataset.silver.dataset_id
  service_account_name   = google_service_account.pipeline.email

  params = {
    query = file("\${path.module}/sql/${spec.steps[0]?.id ?? "silver"}_${spec.steps[0]?.target.table ?? spec.bronze.table}.sql")
  }
}
`
      : ""
  }`;

  return [
    {
      filename: "versions.tf",
      content: `terraform {
  required_version = ">= 1.5.0"
  required_providers {
    google = { source = "hashicorp/google", version = "~> 5.0" }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}
`,
    },
    {
      filename: "variables.tf",
      content: `variable "project_id" {
  type    = string
  default = "${spec.gcpProjectId ?? ""}"
}

variable "region" {
  type    = string
  default = "${spec.region}"
}

variable "bucket_name" {
  type    = string
  default = "${spec.bucket}"
}

variable "bronze_database" {
  type    = string
  default = "${spec.bronze.database}"
}

variable "silver_database" {
  type    = string
  default = "${spec.silver?.database ?? spec.bronze.database.replace(/bronze/i, "silver")}"
}

variable "gold_database" {
  type    = string
  default = "${spec.gold?.database ?? spec.bronze.database.replace(/bronze/i, "gold")}"
}
`,
    },
    { filename: "main.tf", content: main },
    { filename: `schema/${spec.bronze.table}.json`, content: `${schema}\n` },
    {
      filename: "outputs.tf",
      content: `output "lake_bucket" { value = google_storage_bucket.lake.name }
output "bronze_table" { value = "\${var.project_id}.\${google_bigquery_dataset.bronze.dataset_id}.${spec.bronze.table}" }
output "pipeline_service_account" { value = google_service_account.pipeline.email }
`,
    },
  ];
}

function azureTerraform(spec: DeploySpec): DeployFile[] {
  const name = slug(spec.projectName);
  const cols = spec.columns.map((c) => `  [${c.name}] ${TSQL_TYPE[c.type] ?? "nvarchar(4000)"}`).join(",\n");
  const main = `resource "azurerm_resource_group" "rg" {
  name     = var.resource_group
  location = var.region
}

resource "azurerm_storage_account" "lake" {
  name                     = var.storage_account
  resource_group_name      = azurerm_resource_group.rg.name
  location                 = azurerm_resource_group.rg.location
  account_tier             = "Standard"
  account_replication_type = "LRS"
  is_hns_enabled           = true
  min_tls_version          = "TLS1_2"
}

resource "azurerm_synapse_workspace" "ws" {
  name                                 = var.synapse_workspace
  resource_group_name                  = azurerm_resource_group.rg.name
  location                             = azurerm_resource_group.rg.location
  storage_data_lake_gen2_filesystem_id = azurerm_storage_data_lake_gen2_filesystem.fs.id
  sql_administrator_login              = var.sql_admin_login
  sql_administrator_login_password     = var.sql_admin_password

  identity { type = "SystemAssigned" }
}

resource "azurerm_storage_data_lake_gen2_filesystem" "fs" {
  name               = var.bucket_name
  storage_account_id = azurerm_storage_account.lake.id
}

data "azurerm_client_config" "current" {}

resource "azurerm_synapse_workspace_aad_admin" "pipeline" {
  synapse_workspace_id = azurerm_synapse_workspace.ws.id
  login                = azurerm_synapse_workspace.ws.name
  object_id            = azurerm_synapse_workspace.ws.identity[0].principal_id
  tenant_id            = data.azurerm_client_config.current.tenant_id
}

# principal_id is the managed identity's OBJECT id (not a client/app id).
# skip_service_principal_aad_check avoids failures while the new identity replicates.
resource "azurerm_role_assignment" "synapse_storage" {
  scope                            = azurerm_storage_account.lake.id
  role_definition_name             = "Storage Blob Data Contributor"
  principal_id                     = azurerm_synapse_workspace.ws.identity[0].principal_id
  skip_service_principal_aad_check = true
}

# Serverless SQL is built in — no dedicated pool (and no idle cost) is needed.
resource "azurerm_synapse_firewall_rule" "allow_all" {
  name                 = "allowAll"
  synapse_workspace_id = azurerm_synapse_workspace.ws.id
  start_ip_address     = "0.0.0.0"
  end_ip_address       = "255.255.255.255"
}

# Bronze external table DDL (applied by your CI job or in Synapse Studio):
#
# CREATE EXTERNAL TABLE [${spec.bronze.database}].[${spec.bronze.table}] (
${cols
  .split("\n")
  .map((l) => `# ${l}`)
  .join("\n")}
# ) WITH (LOCATION = '${spec.prefix}/${spec.bronze.table}/', DATA_SOURCE = delta_lake, FILE_FORMAT = delta_csv);

# Publish the linked service, medallion pipeline${spec.scheduleCron ? " and schedule trigger" : ""} into Synapse Studio.
# Synapse pipelines live in the workspace data plane, so they are published with the az CLI
# (requires \`az login\` as an identity with the Synapse Contributor role on the workspace).
resource "terraform_data" "synapse_pipeline" {
  triggers_replace = [
    filesha256("\${path.module}/../synapse/pipeline.json"),
    azurerm_synapse_workspace.ws.id,
  ]
  depends_on = [azurerm_synapse_firewall_rule.allow_all, azurerm_role_assignment.synapse_storage, azurerm_synapse_workspace_aad_admin.pipeline]

  provisioner "local-exec" {
    working_dir = "\${path.module}/.."
    environment = { SYNAPSE_WS = azurerm_synapse_workspace.ws.name }
    command     = <<-EOT
      set -e
${synapsePublishCommands(spec, "synapse").map((c) => `      ${c}`).join("\n")}
    EOT
  }
}

output "synapse_pipeline" { value = "${synapsePipelineName(spec)}" }
`;

  return [
    {
      filename: "versions.tf",
      content: `terraform {
  required_version = ">= 1.5.0"
  required_providers {
    azurerm = { source = "hashicorp/azurerm", version = "~> 3.100" }
  }
}

provider "azurerm" {
  features {}
}
`,
    },
    {
      filename: "variables.tf",
      content: `variable "region" {
  type    = string
  default = "${spec.region || "eastus"}"
}

variable "resource_group" {
  type    = string
  default = "${spec.azureResourceGroup ?? `${name}-rg`}"
}

variable "storage_account" {
  type    = string
  default = "${(spec.azureAccount ?? name.replace(/-/g, "")).slice(0, 24)}"
}

variable "bucket_name" {
  type    = string
  default = "${spec.bucket}"
}

variable "synapse_workspace" {
  type    = string
  default = "${defaultSynapseWorkspace(spec)}"
}

variable "sql_admin_login" {
  type    = string
  default = "deltaadmin"
}

variable "sql_admin_password" {
  type      = string
  sensitive = true
}
`,
    },
    { filename: "main.tf", content: main },
    {
      filename: "outputs.tf",
      content: `output "storage_account" { value = azurerm_storage_account.lake.name }
output "container" { value = azurerm_storage_data_lake_gen2_filesystem.fs.name }
output "synapse_workspace" { value = azurerm_synapse_workspace.ws.name }
`,
    },
  ];
}

export function buildTerraformProject(spec: DeploySpec): DeployFile[] {
  const base =
    spec.provider === "aws" ? awsTerraform(spec) : spec.provider === "gcp" ? gcpTerraform(spec) : azureTerraform(spec);
  return [...base, ...stepSqlFiles(spec)];
}

/** Synapse Studio artifacts (Azure only), published by Terraform, deploy.sh and the YAML workflow. */
function azureSynapseFiles(spec: DeploySpec): DeployFile[] {
  return spec.provider === "azure" ? synapseArtifactFiles(spec, "synapse") : [];
}

/* ------------------------------- CLI commands ------------------------------- */

export function buildCliScript(spec: DeploySpec): string {
  const file = spec.sourceFile ?? `${spec.bronze.table}.csv`;
  const header = `#!/usr/bin/env bash
# Delta — ${spec.provider.toUpperCase()} deployment commands for "${spec.projectName}"
# Run top to bottom. Every value below comes from your completed load run.
set -euo pipefail
`;

  if (spec.provider === "aws") {
    const cols = spec.columns.map((c) => `${c.name} ${GLUE_TYPE[c.type] ?? "string"}`).join(", ");
    return `${header}
REGION="${spec.region}"
BUCKET="${spec.bucket}"
PREFIX="${spec.prefix}"
BRONZE_DB="${spec.bronze.database}"
SILVER_DB="${spec.silver?.database ?? spec.bronze.database.replace(/bronze/i, "silver")}"
GOLD_DB="${spec.gold?.database ?? spec.bronze.database.replace(/bronze/i, "gold")}"
TABLE="${spec.bronze.table}"
LOCAL_FILE="${file}"

# 1. Object storage
aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" \\
  $([ "$REGION" = "us-east-1" ] || echo "--create-bucket-configuration LocationConstraint=$REGION")
aws s3api put-bucket-versioning --bucket "$BUCKET" --versioning-configuration Status=Enabled

# 2. Upload the source file into the bronze prefix
aws s3 cp "$LOCAL_FILE" "s3://$BUCKET/$PREFIX/$TABLE/$LOCAL_FILE"

# 3. Catalog databases
for DB in "$BRONZE_DB" "$SILVER_DB" "$GOLD_DB"; do
  aws glue create-database --database-input "{\\"Name\\":\\"$DB\\"}" --region "$REGION" || true
done

# 4. Register the bronze table with Athena
aws athena start-query-execution --region "$REGION" \\
  --query-string "CREATE EXTERNAL TABLE IF NOT EXISTS $BRONZE_DB.$TABLE (${cols}) ROW FORMAT SERDE 'org.apache.hadoop.hive.serde2.OpenCSVSerde' LOCATION 's3://$BUCKET/$PREFIX/$TABLE/' TBLPROPERTIES ('skip.header.line.count'='1');" \\
  --result-configuration "OutputLocation=s3://$BUCKET/athena-results/"

# 5. Run the medallion transformations
${spec.steps
  .map(
    (s) => `aws athena start-query-execution --region "$REGION" \\
  --query-string "$(cat sql/${s.id}_${s.target.table}.sql)" \\
  --query-execution-context "Database=${s.target.database}" \\
  --result-configuration "OutputLocation=s3://$BUCKET/athena-results/"`,
  )
  .join("\n\n")}
${
  spec.scheduleCron
    ? `
# 6. Schedule the pipeline (${spec.scheduleCron})
aws scheduler create-schedule --name "${slug(spec.projectName)}-schedule" --region "$REGION" \\
  --schedule-expression "${cronToAwsSchedule(spec.scheduleCron)}" \\
  --flexible-time-window "Mode=OFF" \\
  --target "{\\"Arn\\":\\"arn:aws:scheduler:::aws-sdk:athena:startQueryExecution\\",\\"RoleArn\\":\\"$PIPELINE_ROLE_ARN\\"}"`
    : ""
}
`;
  }

  if (spec.provider === "gcp") {
    const schema = spec.columns.map((c) => `${c.name}:${BQ_TYPE[c.type] ?? "STRING"}`).join(",");
    return `${header}
PROJECT="${spec.gcpProjectId ?? "your-project-id"}"
REGION="${spec.region}"
BUCKET="${spec.bucket}"
PREFIX="${spec.prefix}"
BRONZE_DS="${spec.bronze.database}"
SILVER_DS="${spec.silver?.database ?? spec.bronze.database.replace(/bronze/i, "silver")}"
GOLD_DS="${spec.gold?.database ?? spec.bronze.database.replace(/bronze/i, "gold")}"
TABLE="${spec.bronze.table}"
LOCAL_FILE="${file}"

gcloud config set project "$PROJECT"

# 1. Object storage
gcloud storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access || true

# 2. Upload the source file into the bronze prefix
gcloud storage cp "$LOCAL_FILE" "gs://$BUCKET/$PREFIX/$TABLE/$LOCAL_FILE"

# 3. BigQuery datasets
for DS in "$BRONZE_DS" "$SILVER_DS" "$GOLD_DS"; do
  bq --location="$REGION" mk --dataset "$PROJECT:$DS" || true
done

# 4. Load the bronze table
bq load --source_format=CSV --skip_leading_rows=1 --replace \\
  "$PROJECT:$BRONZE_DS.$TABLE" "gs://$BUCKET/$PREFIX/$TABLE/$LOCAL_FILE" \\
  "${schema}"

# 5. Run the medallion transformations
${spec.steps
  .map((s) => `bq query --use_legacy_sql=false --location="$REGION" < sql/${s.id}_${s.target.table}.sql`)
  .join("\n")}

# 6. Service identity for scheduled runs
gcloud iam service-accounts create ${slug(spec.projectName)}-pipeline --display-name="Delta pipeline runner" || true
gcloud projects add-iam-policy-binding "$PROJECT" \\
  --member="serviceAccount:${slug(spec.projectName)}-pipeline@$PROJECT.iam.gserviceaccount.com" \\
  --role="roles/bigquery.jobUser"
${
  spec.scheduleCron
    ? `
# 7. Schedule the pipeline (${spec.scheduleCron})
bq mk --transfer_config --project_id="$PROJECT" --location="$REGION" \\
  --target_dataset="$SILVER_DS" --display_name="${slug(spec.projectName)}-scheduled" \\
  --data_source=scheduled_query \\
  --params="{\\"query\\":\\"$(tr '\\n' ' ' < sql/${spec.steps[0]?.id ?? "silver"}_${spec.steps[0]?.target.table ?? spec.bronze.table}.sql)\\"}" \\
  --schedule="${spec.scheduleCron}"`
    : ""
}
`;
  }

  const account = spec.azureAccount ?? slug(spec.projectName).replace(/-/g, "").slice(0, 24);
  return `${header}
RG="${spec.azureResourceGroup ?? `${slug(spec.projectName)}-rg`}"
REGION="${spec.region || "eastus"}"
ACCOUNT="${account}"
CONTAINER="${spec.bucket}"
PREFIX="${spec.prefix}"
BRONZE_DB="${spec.bronze.database}"
SILVER_DB="${spec.silver?.database ?? spec.bronze.database.replace(/bronze/i, "silver")}"
TABLE="${spec.bronze.table}"
LOCAL_FILE="${file}"
SYNAPSE_WS="${defaultSynapseWorkspace(spec)}"

# 1. Resource group and storage
az group create --name "$RG" --location "$REGION"
az storage account create --name "$ACCOUNT" --resource-group "$RG" --location "$REGION" \\
  --sku Standard_LRS --enable-hierarchical-namespace true --min-tls-version TLS1_2
az storage container create --name "$CONTAINER" --account-name "$ACCOUNT" --auth-mode login

# 2. Upload the source file into the bronze prefix
az storage blob upload --account-name "$ACCOUNT" --container-name "$CONTAINER" \\
  --name "$PREFIX/$TABLE/$LOCAL_FILE" --file "$LOCAL_FILE" --auth-mode login --overwrite

# 3. Synapse workspace (serverless SQL is built in) and a firewall rule for the publish step
az synapse workspace create --name "$SYNAPSE_WS" --resource-group "$RG" --location "$REGION" \\
  --storage-account "$ACCOUNT" --file-system "$PREFIX" \\
  --sql-admin-login-user deltaadmin --sql-admin-login-password "$SQL_ADMIN_PASSWORD"
az synapse workspace firewall-rule create --name allowAll --workspace-name "$SYNAPSE_WS" \\
  --resource-group "$RG" --start-ip-address 0.0.0.0 --end-ip-address 255.255.255.255

# 4. Publish the medallion pipeline into Synapse Studio
${synapsePublishCommands(spec, "synapse").join("\n")}

# 5. Run it once so the silver/gold tables are built
az synapse pipeline create-run --workspace-name "$SYNAPSE_WS" --name ${synapsePipelineName(spec)}
`;
}

export function buildDeployReadme(spec: DeploySpec): string {
  const tfCmd =
    spec.provider === "azure"
      ? 'terraform init && terraform apply -var="sql_admin_password=<choose-a-strong-password>"'
      : "terraform init && terraform apply";
  return `# ${spec.projectName} — ${spec.provider.toUpperCase()} deployment package

Generated by Delta from your completed live load. Every name, region, bucket and
table below is the one your data actually landed in — nothing is a placeholder
except credentials.

## What this deploys

| Layer | Location |
| --- | --- |
| Bronze | \`${spec.bronze.database}.${spec.bronze.table}\` |
${spec.silver ? `| Silver | \`${spec.silver.database}.${spec.silver.table}\` |\n` : ""}${
    spec.gold ? `| Gold | \`${spec.gold.database}.${spec.gold.table}\` |\n` : ""
  }
- Object storage: \`${spec.bucket}/${spec.prefix}\` in \`${spec.region}\`
- Transformations: ${spec.steps.length} SQL step(s) under \`sql/\`
- Schedule: ${spec.scheduleCron ? `\`${spec.scheduleCron}\`` : "not scheduled (run on demand)"}
${spec.mergeKeys?.length ? `- Incremental merge keys: ${spec.mergeKeys.join(", ")}\n` : ""}${
    spec.watermarkColumn ? `- Watermark column: \`${spec.watermarkColumn}\`\n` : ""
  }
## Option A — Terraform (recommended)

\`\`\`bash
cd terraform
${tfCmd}
\`\`\`

## Option B — CLI commands

\`\`\`bash
chmod +x deploy.sh
./deploy.sh
\`\`\`

Authenticate first: \`${
    spec.provider === "aws" ? "aws configure" : spec.provider === "gcp" ? "gcloud auth login" : "az login"
  }\`.

## Files

- \`terraform/\` — complete Terraform project (storage, catalog, tables, identity${
    spec.scheduleCron ? ", schedule" : ""
  })
- \`terraform/sql/\` — the exact transformation SQL Delta ran
- \`deploy.sh\` — ordered, runnable CLI script for the same result
`;
}

export type DeployFormat = "terraform" | "yaml" | "both";

function yamlReadmeSection(spec: DeploySpec): string {
  const template =
    spec.provider === "aws" ? "yaml/cloudformation.yaml" : spec.provider === "azure" ? "yaml/azuredeploy.yaml" : "yaml/gcp-deployment.yaml";
  const apply =
    spec.provider === "aws"
      ? `aws cloudformation deploy --stack-name ${slug(spec.projectName)} --template-file ${template} --capabilities CAPABILITY_NAMED_IAM`
      : spec.provider === "azure"
        ? `az deployment group create --resource-group <resource-group> --template-file ${template}`
        : `# applied by the workflow below, or step by step with gcloud/bq`;
  return `
## Option C — YAML

- \`${template}\` — cloud-native template for this pipeline
- \`yaml/sql/\` — the transformation SQL each step runs
- \`.github/workflows/deploy.yml\` — GitHub Actions workflow that applies the template on every push to \`main\`

Apply it yourself with:

\`\`\`bash
${apply}
\`\`\`

Set the repository secrets the workflow expects under **Settings → Secrets and variables → Actions**.
`;
}

export function buildDeploymentPackage(spec: DeploySpec, format: DeployFormat = "terraform"): DeployFile[] {
  const readme = format === "terraform" ? buildDeployReadme(spec) : `${buildDeployReadme(spec)}${yamlReadmeSection(spec)}`;
  const files: DeployFile[] = [{ filename: "README.md", content: readme }];
  if (format !== "yaml") {
    files.push(
      ...buildTerraformProject(spec).map((f) => ({ filename: `terraform/${f.filename}`, content: f.content })),
      { filename: "deploy.sh", content: buildCliScript(spec) },
    );
  }
  if (spec.provider === "azure") {
    files.push(...azureSynapseFiles(spec));
  }
  if (format !== "terraform") {
    // Imported lazily-by-reference: yaml.ts only depends on package.ts types.
    files.push(...buildYamlFiles(spec));
  }
  return files;
}
