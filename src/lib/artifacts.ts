import { assertResourceNames } from "@/lib/cloud/naming";
/**
 * Deterministic infrastructure/DDL artifact generation.
 * Pure functions so the regression suite can diff their output byte-for-byte.
 */
import type { Col, Dialect } from "@/lib/pipelines/sql";
import { qualified, quoteIdent } from "@/lib/pipelines/sql";

export type ArtifactSpec = {
  provider: "aws" | "gcp" | "azure";
  bucket: string;
  database: string;
  table: string;
  region: string;
  columns: Col[];
};

const TF_TYPE: Record<string, string> = {
  string: "string",
  integer: "bigint",
  float: "double",
  boolean: "boolean",
  timestamp: "timestamp",
  date: "date",
};

export function buildTerraform(spec: ArtifactSpec): string {
  assertResourceNames(spec, ["bucket", "database", "table"]);
  if (spec.provider === "aws") {
    return `terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "~> 5.0" }
  }
}

provider "aws" {
  region = "${spec.region}"
}

resource "aws_s3_bucket" "lake" {
  bucket = "${spec.bucket}"
}

resource "aws_s3_bucket_versioning" "lake" {
  bucket = aws_s3_bucket.lake.id
  versioning_configuration { status = "Enabled" }
}

resource "aws_glue_catalog_database" "bronze" {
  name = "${spec.database}"
}

resource "aws_glue_catalog_table" "${spec.table}" {
  name          = "${spec.table}"
  database_name = aws_glue_catalog_database.bronze.name
  table_type    = "EXTERNAL_TABLE"

  storage_descriptor {
    location      = "s3://${spec.bucket}/bronze/${spec.table}/"
    input_format  = "org.apache.hadoop.mapred.TextInputFormat"
    output_format = "org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat"

${spec.columns.map((c) => `    columns { name = "${c.name}", type = "${TF_TYPE[c.type] ?? "string"}" }`).join("\n")}
  }
}
`;
  }
  if (spec.provider === "gcp") {
    return `terraform {
  required_providers {
    google = { source = "hashicorp/google", version = "~> 5.0" }
  }
}

provider "google" {
  region = "${spec.region}"
}

resource "google_storage_bucket" "lake" {
  name                        = "${spec.bucket}"
  location                    = "${spec.region.toUpperCase()}"
  uniform_bucket_level_access = true
}

resource "google_bigquery_dataset" "bronze" {
  dataset_id = "${spec.database}"
  location   = "${spec.region.toUpperCase()}"
}

resource "google_bigquery_table" "${spec.table}" {
  dataset_id = google_bigquery_dataset.bronze.dataset_id
  table_id   = "${spec.table}"

  schema = jsonencode([
${spec.columns.map((c) => `    { name = "${c.name}", type = "${bqType(c.type)}", mode = "NULLABLE" }`).join(",\n")}
  ])
}
`;
  }
  return `terraform {
  required_providers {
    azurerm = { source = "hashicorp/azurerm", version = "~> 3.0" }
  }
}

provider "azurerm" {
  features {}
}

resource "azurerm_storage_account" "lake" {
  name                     = "${spec.bucket.replace(/-/g, "").slice(0, 24)}"
  resource_group_name      = "${spec.database}rg"
  location                 = "${spec.region}"
  account_tier             = "Standard"
  account_replication_type = "LRS"
  is_hns_enabled           = true
}

resource "azurerm_storage_container" "bronze" {
  name                  = "${spec.table}"
  storage_account_name  = azurerm_storage_account.lake.name
  container_access_type = "private"
}
`;
}

function bqType(t: string) {
  if (t === "integer") return "INT64";
  if (t === "float") return "FLOAT64";
  if (t === "boolean") return "BOOL";
  if (t === "timestamp") return "TIMESTAMP";
  if (t === "date") return "DATE";
  return "STRING";
}

export function buildBicep(spec: ArtifactSpec): string {
  assertResourceNames(spec, ["bucket", "database", "table"]);
  const account = spec.bucket.replace(/-/g, "").slice(0, 24);
  return `param location string = '${spec.region}'

resource lake 'Microsoft.Storage/storageAccounts@2023-01-01' = {
  name: '${account}'
  location: location
  sku: { name: 'Standard_LRS' }
  kind: 'StorageV2'
  properties: { isHnsEnabled: true }
}

resource bronze 'Microsoft.Storage/storageAccounts/blobServices/containers@2023-01-01' = {
  name: '\${lake.name}/default/${spec.table}'
  properties: { publicAccess: 'None' }
}
`;
}

/** External/native table DDL over the landed bronze files, in the target dialect. */
export function buildBronzeDdl(dialect: Dialect, spec: ArtifactSpec): string {
  assertResourceNames(spec, ["bucket", "database", "table"]);
  const target = qualified(dialect, spec.database, spec.table);
  const cols = spec.columns
    .map((c) => `  ${quoteIdent(dialect, c.name)} ${sqlType(dialect, c.type)}`)
    .join(",\n");
  if (dialect === "bigquery") {
    return `CREATE EXTERNAL TABLE IF NOT EXISTS ${target} (
${cols}
)
OPTIONS (
  format = 'CSV',
  skip_leading_rows = 1,
  uris = ['gs://${spec.bucket}/bronze/${spec.table}/*']
);`;
  }
  if (dialect === "athena") {
    return `CREATE EXTERNAL TABLE IF NOT EXISTS ${target} (
${cols}
)
ROW FORMAT SERDE 'org.apache.hadoop.hive.serde2.OpenCSVSerde'
LOCATION 's3://${spec.bucket}/bronze/${spec.table}/'
TBLPROPERTIES ('skip.header.line.count'='1');`;
  }
  return `CREATE EXTERNAL TABLE ${target} (
${cols}
)
WITH (
  LOCATION = 'bronze/${spec.table}/',
  DATA_SOURCE = [${spec.database}_src],
  FILE_FORMAT = [csv_with_header]
);`;
}

function sqlType(dialect: Dialect, t: string) {
  const map: Record<string, Record<Dialect, string>> = {
    string: { bigquery: "STRING", athena: "STRING", synapse: "NVARCHAR(4000)" },
    integer: { bigquery: "INT64", athena: "BIGINT", synapse: "BIGINT" },
    float: { bigquery: "FLOAT64", athena: "DOUBLE", synapse: "FLOAT" },
    boolean: { bigquery: "BOOL", athena: "BOOLEAN", synapse: "BIT" },
    timestamp: { bigquery: "TIMESTAMP", athena: "TIMESTAMP", synapse: "DATETIME2" },
    date: { bigquery: "DATE", athena: "DATE", synapse: "DATE" },
  };
  return (map[t] ?? map.string)[dialect];
}

export function buildAirflowDag(spec: ArtifactSpec): string {
  assertResourceNames(spec, ["bucket", "database", "table"]);
  return `from datetime import datetime, timedelta
from airflow import DAG
from airflow.operators.empty import EmptyOperator

default_args = {"retries": 2, "retry_delay": timedelta(minutes=5)}

with DAG(
    dag_id="${spec.database}_${spec.table}_medallion",
    start_date=datetime(2024, 1, 1),
    schedule="0 3 * * *",
    catchup=False,
    default_args=default_args,
    tags=["${spec.provider}", "medallion"],
) as dag:
    land_bronze = EmptyOperator(task_id="land_bronze")
    build_silver = EmptyOperator(task_id="build_silver")
    build_gold = EmptyOperator(task_id="build_gold")
    quality_checks = EmptyOperator(task_id="quality_checks")

    land_bronze >> build_silver >> quality_checks >> build_gold
`;
}
