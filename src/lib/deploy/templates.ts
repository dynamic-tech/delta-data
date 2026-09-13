/**
 * Provider-native infrastructure templates derived from the same DeploySpec that
 * produces the Terraform project. These are what Delta submits when the user
 * asks it to deploy directly to their cloud account:
 *
 *  - AWS   → CloudFormation template (submitted to CreateStack/UpdateStack)
 *  - Azure → ARM template (submitted as a Resource Manager deployment)
 *  - GCP   → applied through the native BigQuery/GCS REST APIs (no template)
 *
 * Pure functions so the regression suite can diff them byte-for-byte.
 */
import type { DeploySpec } from "@/lib/deploy/package";

const GLUE_TYPE: Record<string, string> = {
  string: "string",
  integer: "bigint",
  float: "double",
  boolean: "boolean",
  timestamp: "timestamp",
  date: "date",
};

function stackSlug(v: string) {
  return (
    v
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "delta"
  );
}

export function deploymentName(spec: DeploySpec) {
  return `delta-${stackSlug(spec.projectName)}`;
}

export function buildCloudFormationTemplate(spec: DeploySpec): Record<string, unknown> {
  const databases = Array.from(
    new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database].filter(Boolean) as string[]),
  );

  const resources: Record<string, unknown> = {
    DataLakeBucket: {
      Type: "AWS::S3::Bucket",
      DeletionPolicy: "Retain",
      Properties: {
        BucketName: spec.bucket,
        BucketEncryption: {
          ServerSideEncryptionConfiguration: [
            { ServerSideEncryptionByDefault: { SSEAlgorithm: "AES256" } },
          ],
        },
        PublicAccessBlockConfiguration: {
          BlockPublicAcls: true,
          BlockPublicPolicy: true,
          IgnorePublicAcls: true,
          RestrictPublicBuckets: true,
        },
        VersioningConfiguration: { Status: "Enabled" },
      },
    },
    AthenaWorkgroup: {
      Type: "AWS::Athena::WorkGroup",
      Properties: {
        Name: `${deploymentName(spec)}-wg`,
        State: "ENABLED",
        WorkGroupConfiguration: {
          ResultConfiguration: {
            OutputLocation: { "Fn::Sub": `s3://${spec.bucket}/athena-results/` },
          },
        },
      },
    },
  };

  databases.forEach((db, i) => {
    resources[`GlueDatabase${i}`] = {
      Type: "AWS::Glue::Database",
      Properties: {
        CatalogId: { Ref: "AWS::AccountId" },
        DatabaseInput: { Name: db, Description: `Delta managed layer: ${db}` },
      },
    };
  });

  resources["BronzeTable"] = {
    Type: "AWS::Glue::Table",
    DependsOn: databases.map((_, i) => `GlueDatabase${i}`),
    Properties: {
      CatalogId: { Ref: "AWS::AccountId" },
      DatabaseName: spec.bronze.database,
      TableInput: {
        Name: spec.bronze.table,
        TableType: "EXTERNAL_TABLE",
        Parameters: { classification: "csv", "skip.header.line.count": "1", EXTERNAL: "TRUE" },
        StorageDescriptor: {
          Columns: spec.columns.map((c) => ({ Name: c.name, Type: GLUE_TYPE[c.type] ?? "string" })),
          Location: `s3://${spec.bucket}/${spec.prefix}/${spec.bronze.table}/`,
          InputFormat: "org.apache.hadoop.mapred.TextInputFormat",
          OutputFormat: "org.apache.hadoop.hive.ql.io.HiveIgnoreKeyTextOutputFormat",
          SerdeInfo: {
            SerializationLibrary: "org.apache.hadoop.hive.serde2.OpenCSVSerde",
            Parameters: { separatorChar: ",", quoteChar: '"', escapeChar: "\\" },
          },
        },
      },
    },
  };

  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description: `Delta data platform for ${spec.projectName} (bronze/silver/gold on S3 + Glue + Athena)`,
    Resources: resources,
    Outputs: {
      BucketName: { Value: { Ref: "DataLakeBucket" } },
      BronzeTable: { Value: `${spec.bronze.database}.${spec.bronze.table}` },
      AthenaWorkgroup: { Value: { Ref: "AthenaWorkgroup" } },
    },
  };
}

export function buildArmTemplate(spec: DeploySpec, storageAccount: string): Record<string, unknown> {
  const container = spec.prefix || "bronze";
  return {
    $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
    contentVersion: "1.0.0.0",
    parameters: {
      location: { type: "string", defaultValue: spec.region || "eastus" },
    },
    resources: [
      {
        type: "Microsoft.Storage/storageAccounts",
        apiVersion: "2023-01-01",
        name: storageAccount,
        location: "[parameters('location')]",
        sku: { name: "Standard_LRS" },
        kind: "StorageV2",
        properties: {
          isHnsEnabled: true,
          minimumTlsVersion: "TLS1_2",
          allowBlobPublicAccess: false,
          supportsHttpsTrafficOnly: true,
        },
      },
      {
        type: "Microsoft.Storage/storageAccounts/blobServices/containers",
        apiVersion: "2023-01-01",
        name: `${storageAccount}/default/${container}`,
        dependsOn: [`[resourceId('Microsoft.Storage/storageAccounts', '${storageAccount}')]`],
        properties: { publicAccess: "None" },
      },
    ],
    outputs: {
      storageAccount: { type: "string", value: storageAccount },
      container: { type: "string", value: container },
      dataLakeUri: {
        type: "string",
        value: `https://${storageAccount}.dfs.core.windows.net/${container}`,
      },
    },
  };
}
