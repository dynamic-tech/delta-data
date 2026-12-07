/**
 * Deterministic, complete deployment-code generation.
 *
 * Given the real values from a finished live load (and optionally a generated
 * medallion pipeline), these pure functions emit a full Terraform project plus
 * a runnable provider CLI script. Pure so the regression suite can diff output
 * byte-for-byte.
 */
import { resourceStem } from "@/lib/cloud/naming";
import { assertDeployResourceNames } from "./resource-names";
import type { Col } from "@/lib/pipelines/sql";
import { buildYamlProject as buildYamlFiles } from "./yaml";
import { defaultSynapseWorkspace, synapseArtifactFiles, synapsePipelineName, synapsePublishCommands } from "@/lib/cloud/synapse-defs";
import { athenaCliRunner, awsPipelineDefinition, awsSchedule, gcpPipelineSql, gcpSchedule, gcpTransferBody } from "@/lib/cloud/pipeline-defs";
import { buildCloudFormationTemplate, deploymentName } from "./templates";
import { athenaSqlForStep } from "@/lib/pipelines/sql";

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
  return resourceStem(v);
}

function cronToGcpSchedule(cron: string) {
  return gcpSchedule(cron);
}

/** Convert a 5-field cron to an EventBridge/Azure-friendly expression. */
function cronToAwsSchedule(cron: string) {
  return awsSchedule(cron);
}

function stepSqlFiles(spec: DeploySpec): DeployFile[] {
  return spec.steps.map((s) => ({
    filename: `sql/${s.id}_${s.target.table}.sql`,
    content: `-- ${s.name}\n-- target: ${s.target.database}.${s.target.table}\n${(spec.provider === "aws" ? athenaSqlForStep(s.sql) : s.sql).trim()}\n`,
  }));
}

/* --------------------------------- Terraform -------------------------------- */

function awsTerraform(spec: DeploySpec): DeployFile[] {
  const name = deploymentName(spec);
  const cols = spec.columns
    .map((c) => `    columns {\n      name = "${c.name}"\n      type = "string"\n    }`)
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
  name = "${name}wg"
  configuration {
    result_configuration { output_location = "s3://\${local.lake_bucket}/athena-results/" }
  }
}

resource "aws_s3_object" "source" {
  bucket = aws_s3_bucket.lake.id
  key    = "${spec.prefix}/${spec.bronze.table}/${spec.sourceFile ?? `${spec.bronze.table}.csv`}"
  source = var.source_file
  etag   = filemd5(var.source_file)
}

resource "terraform_data" "initial_pipeline" {
  triggers_replace = [filemd5(var.source_file), sha256(join("\\n", [${spec.steps.map((step) => `file("\${path.module}/sql/${step.id}_${step.target.table}.sql")`).join(", ")}]))]
  depends_on = [aws_s3_object.source, aws_glue_catalog_table.bronze, aws_glue_catalog_database.silver, aws_glue_catalog_database.gold, aws_athena_workgroup.delta]
  provisioner "local-exec" {
    interpreter = ["bash", "-c"]
    command = <<-EOT
      set -euo pipefail
      REGION="\${var.region}"
      BUCKET="\${var.bucket_name}"
      WORKGROUP="${name}wg"
      ${athenaCliRunner()}
      ${spec.steps.map((step) => `athena_query "$(cat \${path.module}/sql/${step.id}_${step.target.table}.sql)" "${step.target.database}"`).join("\n      ")}
      athena_query 'SELECT * FROM "${spec.bronze.database}"."${spec.bronze.table}" LIMIT 1' "${spec.bronze.database}"
    EOT
  }
}

resource "aws_iam_role" "pipeline" {
  name = "${name}pipeline"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Principal = { Service = "states.amazonaws.com" }
      Action = "sts:AssumeRole"
    }]
  })
}

resource "aws_iam_role_policy" "pipeline" {
  name = "${name}pipelinepolicy"
  role = aws_iam_role.pipeline.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = ["s3:GetObject", "s3:PutObject", "s3:ListBucket", "s3:GetBucketLocation", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"]
        Resource = [aws_s3_bucket.lake.arn, "\${aws_s3_bucket.lake.arn}/*"]
      },
      {
        Effect = "Allow"
        Action = ["athena:StartQueryExecution", "athena:GetQueryExecution", "athena:BatchGetQueryExecution", "athena:GetQueryResults", "athena:StopQueryExecution", "athena:GetWorkGroup", "athena:GetDataCatalog"]
        Resource = "*"
      },
      {
        Effect = "Allow"
        Action = ["glue:Get*", "glue:CreateTable", "glue:UpdateTable", "glue:DeleteTable", "glue:CreateDatabase"]
        Resource = "*"
      }
    ]
  })
}
${
  schedule
    ? `
resource "aws_scheduler_schedule" "pipeline" {
  name                = "${name}schedule"
  schedule_expression = "${schedule}"
  flexible_time_window { mode = "OFF" }

  target {
    arn      = aws_sfn_state_machine.pipeline.arn
    role_arn = aws_iam_role.scheduler.arn
    input    = "{}"
  }
  depends_on = [aws_iam_role_policy.scheduler]
}

resource "aws_sfn_state_machine" "pipeline" {
  name       = "${name}pipeline"
  role_arn   = aws_iam_role.pipeline.arn
  definition = file("\${path.module}/state-machine.json")
  depends_on = [aws_iam_role_policy.pipeline, aws_athena_workgroup.delta, aws_glue_catalog_table.bronze]
}

resource "aws_iam_role" "scheduler" {
  name = "${name}scheduler"
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{ Effect = "Allow", Principal = { Service = "scheduler.amazonaws.com" }, Action = "sts:AssumeRole" }]
  })
}

resource "aws_iam_role_policy" "scheduler" {
  name = "${name}schedulerpolicy"
  role = aws_iam_role.scheduler.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{ Effect = "Allow", Action = "states:StartExecution", Resource = aws_sfn_state_machine.pipeline.arn }]
  })
}
`
    : ""
}`;

  return [
    ...(schedule ? [{ filename: "state-machine.json", content: `${JSON.stringify(awsPipelineDefinition(spec, `${name}wg`), null, 2)}\n` }] : []),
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

variable "source_file" {
  type    = string
  default = "../${spec.sourceFile ?? `${spec.bronze.table}.csv`}"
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

  schema = file("\${path.module}/schema/${spec.bronze.table}.json")
}

resource "google_storage_bucket_object" "source" {
  name   = "${spec.prefix}/${spec.bronze.table}/${spec.sourceFile ?? `${spec.bronze.table}.csv`}"
  bucket = google_storage_bucket.lake.name
  source = var.source_file
}

resource "google_bigquery_job" "bronze_load" {
  job_id   = "${name}bronze\${replace(terraform_data.job_revision.id, "-", "")}"
  location = upper(var.region)
  load {
    source_uris = ["gs://\${google_storage_bucket.lake.name}/\${google_storage_bucket_object.source.name}"]
    source_format = "CSV"
    skip_leading_rows = 1
    allow_quoted_newlines = true
    write_disposition = "WRITE_TRUNCATE"
    destination_table {
      project_id = var.project_id
      dataset_id = google_bigquery_dataset.bronze.dataset_id
      table_id   = google_bigquery_table.bronze.table_id
    }
  }
}

resource "terraform_data" "job_revision" {
  triggers_replace = [var.project_id, var.region, var.bucket_name, filemd5(var.source_file), sha256(file("\${path.module}/schema/${spec.bronze.table}.json")), sha256(join("\\n", [${spec.steps.map((step) => `file("\${path.module}/sql/${step.id}_${step.target.table}.sql")`).join(", ")}]))]
}

resource "google_service_account" "pipeline" {
  account_id   = "${name.slice(0, 21)}pipeline"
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
  job_id   = "${name}${resourceStem(s.id)}\${replace(terraform_data.job_revision.id, "-", "")}"
  location = upper(var.region)

  query {
    query              = file("\${path.module}/sql/${s.id}_${s.target.table}.sql")
    use_legacy_sql     = false
    priority           = "INTERACTIVE"
  }
  depends_on = [google_bigquery_job.${i === 0 ? "bronze_load" : spec.steps[i - 1].id}, google_bigquery_dataset.silver, google_bigquery_dataset.gold]
}
`,
  )
  .join("")}${
    spec.scheduleCron
      ? `
resource "google_bigquery_data_transfer_config" "scheduled" {
  display_name           = "${name}scheduled"
  location               = upper(var.region)
  data_source_id         = "scheduled_query"
  schedule               = "${cronToGcpSchedule(spec.scheduleCron)}"
  service_account_name   = google_service_account.pipeline.email

  params = {
    query = file("\${path.module}/sql/pipeline.sql")
  }
  depends_on = [google_project_iam_member.bq, google_project_iam_member.bq_editor, google_storage_bucket_iam_member.lake, google_service_account_iam_member.transfer, google_bigquery_job.${spec.steps.at(-1)?.id ?? "bronze_load"}]
}

data "google_project" "current" { project_id = var.project_id }

resource "google_project_service" "transfer" {
  project = var.project_id
  service = "bigquerydatatransfer.googleapis.com"
  disable_on_destroy = false
}

resource "google_project_service_identity" "transfer" {
  provider = google-beta
  project  = var.project_id
  service  = google_project_service.transfer.service
}

resource "google_service_account_iam_member" "transfer" {
  service_account_id = google_service_account.pipeline.name
  role   = "roles/iam.serviceAccountTokenCreator"
  member = "serviceAccount:\${google_project_service_identity.transfer.email}"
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
    google-beta = { source = "hashicorp/google-beta", version = "~> 5.0" }
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
}

provider "google-beta" { project = var.project_id }
`,
    },
    {
      filename: "variables.tf",
      content: `variable "project_id" {
  type    = string
  default = "${spec.gcpProjectId ?? ""}"
}

variable "source_file" {
  type    = string
  default = "../${spec.sourceFile ?? `${spec.bronze.table}.csv`}"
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
  default = "${spec.azureResourceGroup ?? `${name}rg`}"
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
  assertDeployResourceNames(spec);
  const base =
    spec.provider === "aws" ? awsTerraform(spec) : spec.provider === "gcp" ? gcpTerraform(spec) : azureTerraform(spec);
  return [...base, ...stepSqlFiles(spec), ...(spec.provider === "gcp" ? [{ filename: "sql/pipeline.sql", content: `${gcpPipelineSql(spec)}\n` }] : [])];
}

/** Synapse Studio artifacts (Azure only), published by Terraform, deploy.sh and the YAML workflow. */
function azureSynapseFiles(spec: DeploySpec): DeployFile[] {
  return spec.provider === "azure" ? synapseArtifactFiles(spec, "synapse") : [];
}

/* ------------------------------- CLI commands ------------------------------- */

export function buildCliScript(spec: DeploySpec): string {
  assertDeployResourceNames(spec);
  const file = spec.sourceFile ?? `${spec.bronze.table}.csv`;
  const header = `#!/usr/bin/env bash
# Delta — ${spec.provider.toUpperCase()} deployment commands for "${spec.projectName}"
# Run top to bottom. Every value below comes from your completed load run.
set -euo pipefail
`;

  if (spec.provider === "aws") {
    const databases = [...new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database, ...spec.steps.map((step) => step.target.database)].filter(Boolean) as string[])];
    return `${header}
REGION="${spec.region}"
BUCKET="${spec.bucket}"
PREFIX="${spec.prefix}"
TABLE="${spec.bronze.table}"
WORKGROUP="${deploymentName(spec)}wg"
LOCAL_FILE="\${SOURCE_FILE:-${file}}"

if bucket_error=$(aws s3api head-bucket --bucket "$BUCKET" --region "$REGION" 2>&1); then
  :
elif [[ "$bucket_error" == *"(404)"* ]]; then
  if [[ "$REGION" == "us-east-1" ]]; then
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION"
  else
    aws s3api create-bucket --bucket "$BUCKET" --region "$REGION" --create-bucket-configuration "LocationConstraint=$REGION"
  fi
  aws s3api put-public-access-block --bucket "$BUCKET" --public-access-block-configuration BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true
else
  echo "$bucket_error" >&2; exit 1
fi
aws s3 cp "$LOCAL_FILE" "s3://$BUCKET/$PREFIX/$TABLE/${file}"

for DB in ${databases.map((database) => `"${database}"`).join(" ")}; do
  if db_error=$(aws glue get-database --name "$DB" --region "$REGION" 2>&1); then
    :
  elif [[ "$db_error" == *"EntityNotFoundException"* ]]; then
    aws glue create-database --database-input "$(jq -cn --arg name "$DB" '{Name:$name}')" --region "$REGION"
  else
    echo "$db_error" >&2; exit 1
  fi
done

if workgroup_error=$(aws athena get-work-group --work-group "$WORKGROUP" --region "$REGION" 2>&1); then
  :
elif [[ "$workgroup_error" == *"InvalidRequestException"* && "$workgroup_error" == *"not found"* ]]; then
  aws athena create-work-group --name "$WORKGROUP" --region "$REGION" --configuration "$(jq -cn --arg output "s3://$BUCKET/athena-results/" '{ResultConfiguration:{OutputLocation:$output}}')"
else
  echo "$workgroup_error" >&2; exit 1
fi
if table_error=$(aws glue get-table --database-name "${spec.bronze.database}" --name "$TABLE" --region "$REGION" 2>&1); then
  aws glue update-table --database-name "${spec.bronze.database}" --table-input file://bronze-table.json --region "$REGION"
elif [[ "$table_error" == *"EntityNotFoundException"* ]]; then
  aws glue create-table --database-name "${spec.bronze.database}" --table-input file://bronze-table.json --region "$REGION"
else
  echo "$table_error" >&2; exit 1
fi

${athenaCliRunner()}
${spec.steps.map((step) => `athena_query "$(cat sql/${step.id}_${step.target.table}.sql)" "${step.target.database}"`).join("\n")}
athena_query 'SELECT * FROM "${spec.bronze.database}"."${spec.bronze.table}" LIMIT 1' "${spec.bronze.database}"
${spec.scheduleCron ? `if current_template=$(aws cloudformation get-template --region "$REGION" --stack-name "${deploymentName(spec)}" --query TemplateBody --output json 2>stack-error.log); then
  jq 'if type == "string" then fromjson else . end' <<< "$current_template" > current-stack.json
  jq -s '.[0].Resources += .[1].Resources | .[0].Outputs += (.[1].Outputs // {}) | .[0]' current-stack.json aws-schedule.json > merged-stack.json
  aws cloudformation deploy --region "$REGION" --stack-name "${deploymentName(spec)}" --template-file merged-stack.json --capabilities CAPABILITY_NAMED_IAM
elif grep -qi 'does not exist' stack-error.log; then
  aws cloudformation deploy --region "$REGION" --stack-name "${deploymentName(spec)}automation" --template-file aws-schedule.json --capabilities CAPABILITY_NAMED_IAM
else
  cat stack-error.log >&2; exit 1
fi` : ""}
`;
  }

  if (spec.provider === "gcp") {
    const schema = spec.columns.map((c) => `${c.name}:${BQ_TYPE[c.type] ?? "STRING"}`).join(",");
    return `${header}
PROJECT="\${GCP_PROJECT:-${spec.gcpProjectId ?? "your-project-id"}}"
REGION="\${GCP_LOCATION:-${spec.region}}"
BUCKET="${spec.bucket}"
PREFIX="${spec.prefix}"
BRONZE_DS="${spec.bronze.database}"
SILVER_DS="${spec.silver?.database ?? spec.bronze.database.replace(/bronze/i, "silver")}"
GOLD_DS="${spec.gold?.database ?? spec.bronze.database.replace(/bronze/i, "gold")}"
TABLE="${spec.bronze.table}"
LOCAL_FILE="\${SOURCE_FILE:-${file}}"

gcloud config set project "$PROJECT"

# 1. Object storage
if bucket_info=$(gcloud storage buckets describe "gs://$BUCKET" --format=json 2>bucket-error.log); then
  [[ "$(jq -r .location <<< "$bucket_info" | tr '[:upper:]' '[:lower:]')" == "\${REGION,,}" ]] || { echo "GCS bucket location differs from $REGION" >&2; exit 1; }
elif grep -q '404' bucket-error.log; then
  gcloud storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access --public-access-prevention
else
  cat bucket-error.log >&2; exit 1
fi

# 2. Upload the source file into the bronze prefix
gcloud storage cp "$LOCAL_FILE" "gs://$BUCKET/$PREFIX/$TABLE/${file}"

# 3. BigQuery datasets
for DS in ${[...new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database, ...spec.steps.map((step) => step.target.database)].filter(Boolean) as string[])].map((dataset) => `"${dataset}"`).join(" ")}; do
  if dataset_info=$(bq --project_id="$PROJECT" --format=json show "$PROJECT:$DS" 2>dataset-error.log); then
    [[ "$(jq -r .location <<< "$dataset_info" | tr '[:upper:]' '[:lower:]')" == "\${REGION,,}" ]] || { echo "Dataset $DS has a different location" >&2; exit 1; }
  elif grep -qi 'not found' dataset-error.log; then
    bq --project_id="$PROJECT" --location="$REGION" mk --dataset "$PROJECT:$DS"
  else
    cat dataset-error.log >&2; exit 1
  fi
done

# 4. Load the bronze table
bq --project_id="$PROJECT" --location="$REGION" load --source_format=CSV --skip_leading_rows=1 --allow_quoted_newlines --replace \\
  "$PROJECT:$BRONZE_DS.$TABLE" "gs://$BUCKET/$PREFIX/$TABLE/${file}" \\
  "${schema}"

# 5. Run the medallion transformations
${spec.steps
  .map((s) => `bq --project_id="$PROJECT" --location="$REGION" query --use_legacy_sql=false < sql/${s.id}_${s.target.table}.sql`)
  .join("\n")}

${
  spec.scheduleCron
    ? `
: "\${PIPELINE_SERVICE_ACCOUNT:?Set the scheduled-query execution service account}"
TOKEN=$(gcloud auth print-access-token)
BASE="https://bigquerydatatransfer.googleapis.com/v1/projects/$PROJECT/locations/\${REGION,,}/transferConfigs"
MATCHES='[]'
PAGE_TOKEN=''
while :; do
  PAGE=$(curl --fail-with-body --silent --show-error --get "$BASE" -H "Authorization: Bearer $TOKEN" --data-urlencode pageSize=1000 --data-urlencode "pageToken=$PAGE_TOKEN")
  FOUND=$(jq -c --arg display 'Delta ${spec.bronze.database}.${spec.bronze.table}' '.transferConfigs // [] | map(select(.displayName == $display and .dataSourceId == "scheduled_query"))' <<< "$PAGE")
  MATCHES=$(jq -cn --argjson current "$MATCHES" --argjson found "$FOUND" '$current + $found')
  PAGE_TOKEN=$(jq -r '.nextPageToken // ""' <<< "$PAGE")
  [[ -z "$PAGE_TOKEN" ]] && break
done
COUNT=$(jq length <<< "$MATCHES")
[[ "$COUNT" -le 1 ]] || { echo "Duplicate managed schedules exist" >&2; exit 1; }
ACCOUNT=$(jq -rn --arg account "$PIPELINE_SERVICE_ACCOUNT" '$account | @uri')
if [[ "$COUNT" == 1 ]]; then
  NAME=$(jq -r '.[0].name' <<< "$MATCHES")
  curl --fail-with-body --silent --show-error -X PATCH "https://bigquerydatatransfer.googleapis.com/v1/$NAME?updateMask=display_name,schedule,params,disabled&serviceAccountName=$ACCOUNT" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data-binary @gcp-schedule.json
else
  curl --fail-with-body --silent --show-error -X POST "$BASE?serviceAccountName=$ACCOUNT" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' --data-binary @gcp-schedule.json
fi`
    : ""
}
`;
  }

  const account = spec.azureAccount ?? slug(spec.projectName).replace(/-/g, "").slice(0, 24);
  return `${header}
RG="${spec.azureResourceGroup ?? `${slug(spec.projectName)}rg`}"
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

Import existing resources into Terraform state before applying. Live loads and
direct deployments may already own the named bucket/catalog/datasets. Choose
one infrastructure owner; do not recreate or manage the same schedule in two
stacks. Keep the generated warehouse names consistent with the SQL files.
${spec.provider !== "azure" ? `Provide the original CSV locally with the Terraform \`source_file\` variable or the CLI \`SOURCE_FILE\` environment variable. Data bytes are not bundled.\n` : ""}${spec.provider === "aws" ? "Initial Terraform queries require Bash and AWS CLI authenticated to the same account as the provider. CSV bronze is raw strings; silver/gold are Athena views.\n" : ""}${spec.provider === "gcp" ? "For schedules, enable BigQuery Data Transfer, allow service-account impersonation, and grant its service agent token creation on the runner. CLI schedules require PIPELINE_SERVICE_ACCOUNT.\n" : ""}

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
- \`.github/workflows/deploy.yml\` — GitHub Actions deployment workflow
${spec.provider !== "azure" ? "- AWS/Google workflows download the previously landed source, then run the bundled deploy.sh and its SQL/JSON dependencies. The Google YAML manifest is descriptive, not a gcloud deployment resource.\n" : ""}

Apply it yourself with:

\`\`\`bash
${apply}
\`\`\`

Set the repository secrets the workflow expects under **Settings → Secrets and variables → Actions**.
`;
}

export function buildDeploymentPackage(spec: DeploySpec, format: DeployFormat = "terraform"): DeployFile[] {
  assertDeployResourceNames(spec);
  const readme = format === "terraform" ? buildDeployReadme(spec) : `${buildDeployReadme(spec)}${yamlReadmeSection(spec)}`;
  const files: DeployFile[] = [{ filename: "README.md", content: readme }];
  if (format !== "yaml") {
    files.push(
      ...buildTerraformProject(spec).map((f) => ({ filename: `terraform/${f.filename}`, content: f.content })),
      ...(spec.provider === "azure" ? [{ filename: "deploy.sh", content: buildCliScript(spec) }] : []),
    );
  }
  if (spec.provider !== "azure") {
    files.push({ filename: "deploy.sh", content: buildCliScript(spec) }, ...stepSqlFiles(spec));
    if (spec.provider === "gcp") {
      files.push({ filename: "sql/pipeline.sql", content: `${gcpPipelineSql(spec)}\n` });
      if (spec.scheduleCron) files.push({ filename: "gcp-schedule.json", content: `${JSON.stringify(gcpTransferBody(spec), null, 2)}\n` });
    } else {
      const definition = buildCloudFormationTemplate(spec) as { Resources: { BronzeTable: { Properties: { TableInput: unknown } } } };
      files.push({ filename: "bronze-table.json", content: `${JSON.stringify(definition.Resources.BronzeTable.Properties.TableInput, null, 2)}\n` });
      if (spec.scheduleCron) files.push({ filename: "aws-schedule.json", content: `${JSON.stringify(buildCloudFormationTemplate(spec, { bucket: true, workgroup: true, bronzeTable: true, databases: [spec.bronze.database, spec.silver?.database, spec.gold?.database, ...spec.steps.map((step) => step.target.database)].filter(Boolean) as string[] }), null, 2)}\n` });
    }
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
