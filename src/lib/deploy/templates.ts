import { resourceStem, assertResourceNames } from "@/lib/cloud/naming";
import { assertDeployResourceNames } from "./resource-names";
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
import { awsPipelineDefinition, awsSchedule } from "@/lib/cloud/pipeline-defs";
import { BUILTIN_ROLES } from "@/lib/cloud/azure-model";

const GLUE_TYPE: Record<string, string> = {
  string: "string",
  integer: "bigint",
  float: "double",
  boolean: "boolean",
  timestamp: "timestamp",
  date: "date",
};

export function deploymentName(spec: DeploySpec) {
  return `delta${resourceStem(spec.projectName).slice(0, 48)}`;
}

export function buildCloudFormationTemplate(spec: DeploySpec, reuse: { bucket?: boolean; databases?: string[]; bronzeTable?: boolean; workgroup?: boolean } = {}): Record<string, unknown> {
  assertDeployResourceNames(spec);
  const databases = Array.from(
    new Set([spec.bronze.database, spec.silver?.database, spec.gold?.database, ...spec.steps.map((step) => step.target.database)].filter(Boolean) as string[]),
  );

  const resources: Record<string, unknown> = {
    DataLakeBucket: {
      Type: "AWS::S3::Bucket",
      DeletionPolicy: "Retain",
      UpdateReplacePolicy: "Retain",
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
        Name: `${deploymentName(spec)}wg`,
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
    if (reuse.databases?.includes(db)) return;
    resources[`GlueDatabase${i}`] = {
      Type: "AWS::Glue::Database",
      DeletionPolicy: "Retain",
      Properties: {
        CatalogId: { Ref: "AWS::AccountId" },
        DatabaseInput: { Name: db, Description: `Delta managed layer: ${db}` },
      },
    };
  });

  resources["BronzeTable"] = {
    Type: "AWS::Glue::Table",
    DependsOn: databases.flatMap((database, index) => reuse.databases?.includes(database) ? [] : [`GlueDatabase${index}`]),
    DeletionPolicy: "Retain",
    Properties: {
      CatalogId: { Ref: "AWS::AccountId" },
      DatabaseName: spec.bronze.database,
      TableInput: {
        Name: spec.bronze.table,
        TableType: "EXTERNAL_TABLE",
        Parameters: { classification: "csv", "skip.header.line.count": "1", EXTERNAL: "TRUE" },
        StorageDescriptor: {
          Columns: spec.columns.map((c) => ({ Name: c.name, Type: "string" })),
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
  if (reuse.bucket) delete resources.DataLakeBucket;
  if (reuse.bronzeTable) delete resources.BronzeTable;
  if (reuse.workgroup) delete resources.AthenaWorkgroup;
  if (spec.scheduleCron) {
    const workgroup = `${deploymentName(spec)}wg`;
    resources.PipelineRole = {
      Type: "AWS::IAM::Role",
      Properties: {
        RoleName: `${deploymentName(spec)}pipelinerole`,
        AssumeRolePolicyDocument: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: "states.amazonaws.com" }, Action: "sts:AssumeRole" }] },
        Policies: [{ PolicyName: "athenapipeline", PolicyDocument: { Version: "2012-10-17", Statement: [
          { Effect: "Allow", Action: ["athena:StartQueryExecution", "athena:GetQueryExecution", "athena:BatchGetQueryExecution", "athena:GetQueryResults", "athena:StopQueryExecution", "athena:GetWorkGroup"], Resource: { "Fn::Sub": `arn:\${AWS::Partition}:athena:\${AWS::Region}:\${AWS::AccountId}:workgroup/${workgroup}` } },
          { Effect: "Allow", Action: ["athena:GetDataCatalog"], Resource: { "Fn::Sub": "arn:${AWS::Partition}:athena:${AWS::Region}:${AWS::AccountId}:datacatalog/AwsDataCatalog" } },
          { Effect: "Allow", Action: ["glue:GetDatabase", "glue:GetDatabases", "glue:GetTable", "glue:GetTables", "glue:GetPartitions", "glue:GetPartition", "glue:CreateTable", "glue:UpdateTable", "glue:DeleteTable"], Resource: [{ "Fn::Sub": "arn:${AWS::Partition}:glue:${AWS::Region}:${AWS::AccountId}:catalog" }, ...databases.flatMap((database) => [{ "Fn::Sub": `arn:\${AWS::Partition}:glue:\${AWS::Region}:\${AWS::AccountId}:database/${database}` }, { "Fn::Sub": `arn:\${AWS::Partition}:glue:\${AWS::Region}:\${AWS::AccountId}:table/${database}/*` }])] },
          { Effect: "Allow", Action: ["s3:ListBucket", "s3:GetBucketLocation"], Resource: { "Fn::Sub": `arn:\${AWS::Partition}:s3:::${spec.bucket}` } },
          { Effect: "Allow", Action: ["s3:GetObject", "s3:PutObject", "s3:AbortMultipartUpload", "s3:ListMultipartUploadParts"], Resource: { "Fn::Sub": `arn:\${AWS::Partition}:s3:::${spec.bucket}/*` } },
        ] } }],
      },
    };
    resources.PipelineStateMachine = { Type: "AWS::StepFunctions::StateMachine", DependsOn: !reuse.workgroup ? ["AthenaWorkgroup"] : [], Properties: { StateMachineName: `${deploymentName(spec)}pipeline`, StateMachineType: "STANDARD", RoleArn: { "Fn::GetAtt": ["PipelineRole", "Arn"] }, Definition: awsPipelineDefinition(spec, workgroup) } };
    resources.SchedulerRole = { Type: "AWS::IAM::Role", Properties: { RoleName: `${deploymentName(spec)}schedulerrole`, AssumeRolePolicyDocument: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: "scheduler.amazonaws.com" }, Action: "sts:AssumeRole" }] }, Policies: [{ PolicyName: "startpipeline", PolicyDocument: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Action: "states:StartExecution", Resource: { Ref: "PipelineStateMachine" } }] } }] } };
    resources.PipelineSchedule = { Type: "AWS::Scheduler::Schedule", Properties: { Name: `${deploymentName(spec)}schedule`, ScheduleExpression: awsSchedule(spec.scheduleCron), ScheduleExpressionTimezone: "UTC", State: "ENABLED", FlexibleTimeWindow: { Mode: "OFF" }, Target: { Arn: { Ref: "PipelineStateMachine" }, RoleArn: { "Fn::GetAtt": ["SchedulerRole", "Arn"] }, Input: "{}" } } };
  }

  return {
    AWSTemplateFormatVersion: "2010-09-09",
    Description: `Delta data platform for ${spec.projectName} (bronze/silver/gold on S3 + Glue + Athena)`,
    Resources: resources,
    Outputs: {
      BucketName: { Value: reuse.bucket ? spec.bucket : { Ref: "DataLakeBucket" } },
      BronzeTable: { Value: `${spec.bronze.database}.${spec.bronze.table}` },
      AthenaWorkgroup: { Value: reuse.workgroup ? `${deploymentName(spec)}wg` : { Ref: "AthenaWorkgroup" } },
    },
  };
}

export type AzureResourceNames = {
  storageAccount: string;
  keyVault?: string | null;
  synapseWorkspace?: string | null;
};

/**
 * The full Azure footprint Delta needs: ADLS Gen2 storage with bronze/silver/gold
 * containers, a Key Vault for the pipeline's secrets, a Synapse workspace with its
 * serverless SQL endpoint, and the role assignments that let the workspace identity
 * read and write the lake and the vault.
 */
export function buildArmTemplate(spec: DeploySpec, names: AzureResourceNames | string): Record<string, unknown> {
  assertDeployResourceNames(spec);
  const resolved: AzureResourceNames = typeof names === "string" ? { storageAccount: names } : names;
  assertResourceNames(resolved, ["storageAccount", "keyVault", "synapseWorkspace"]);
  const storageAccount = resolved.storageAccount;
  const keyVault = resolved.keyVault ?? null;
  const workspace = resolved.synapseWorkspace ?? null;
  const bronzeContainer = spec.bucket || "bronze";
  const containers = Array.from(new Set([bronzeContainer, "silver", "gold"]));
  const storageId = `[resourceId('Microsoft.Storage/storageAccounts', '${storageAccount}')]`;
  const resources: Array<Record<string, unknown>> = [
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
    ...containers.map((c) => ({
      type: "Microsoft.Storage/storageAccounts/blobServices/containers",
      apiVersion: "2023-01-01",
      name: `${storageAccount}/default/${c}`,
      dependsOn: [storageId],
      properties: { publicAccess: "None" },
    })),
  ];

  if (keyVault) {
    resources.push({
      type: "Microsoft.KeyVault/vaults",
      apiVersion: "2023-07-01",
      name: keyVault,
      location: "[parameters('location')]",
      properties: {
        tenantId: "[subscription().tenantId]",
        sku: { family: "A", name: "standard" },
        accessPolicies: [],
        enableRbacAuthorization: true,
        enableSoftDelete: true,
        softDeleteRetentionInDays: 7,
        publicNetworkAccess: "Enabled",
      },
    });
  }

  if (workspace) {
    const workspaceId = `[resourceId('Microsoft.Synapse/workspaces', '${workspace}')]`;
    const principal = `[reference(resourceId('Microsoft.Synapse/workspaces', '${workspace}'), '2021-06-01', 'Full').identity.principalId]`;
    resources.push(
      {
        type: "Microsoft.Synapse/workspaces",
        apiVersion: "2021-06-01",
        name: workspace,
        location: "[parameters('location')]",
        identity: { type: "SystemAssigned" },
        dependsOn: [storageId, `[resourceId('Microsoft.Storage/storageAccounts/blobServices/containers', '${storageAccount}', 'default', '${bronzeContainer}')]`],
        properties: {
          sqlAdministratorLogin: "[parameters('sqlAdministratorLogin')]",
          sqlAdministratorLoginPassword: "[parameters('sqlAdministratorLoginPassword')]",
          defaultDataLakeStorage: {
            accountUrl: `https://${storageAccount}.dfs.core.windows.net`,
            filesystem: bronzeContainer,
            createManagedPrivateEndpoint: false,
          },
          managedVirtualNetwork: "",
          publicNetworkAccess: "Enabled",
        },
      },
      {
        type: "Microsoft.Synapse/workspaces/administrators",
        apiVersion: "2021-06-01",
        name: `${workspace}/activeDirectory`,
        dependsOn: [workspaceId],
        properties: {
          administratorType: "ActiveDirectory",
          login: workspace,
          sid: principal,
          tenantId: "[subscription().tenantId]",
        },
      },
      {
        type: "Microsoft.Synapse/workspaces/firewallRules",
        apiVersion: "2021-06-01",
        name: `${workspace}/allowAll`,
        dependsOn: [workspaceId],
        properties: { startIpAddress: "0.0.0.0", endIpAddress: "255.255.255.255" },
      },
      {
        type: "Microsoft.Authorization/roleAssignments",
        apiVersion: "2022-04-01",
        name: `[guid(resourceId('Microsoft.Storage/storageAccounts', '${storageAccount}'), '${workspace}', 'blob-contributor')]`,
        scope: storageId,
        dependsOn: [storageId, workspaceId],
        properties: {
          roleDefinitionId: `[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '${BUILTIN_ROLES["Storage Blob Data Contributor"]}')]`,
          principalId: principal,
          principalType: "ServicePrincipal",
        },
      },
    );
    if (keyVault) {
      resources.push({
        type: "Microsoft.Authorization/roleAssignments",
        apiVersion: "2022-04-01",
        name: `[guid(resourceId('Microsoft.KeyVault/vaults', '${keyVault}'), '${workspace}', 'secrets-user')]`,
        scope: `[resourceId('Microsoft.KeyVault/vaults', '${keyVault}')]`,
        dependsOn: [`[resourceId('Microsoft.KeyVault/vaults', '${keyVault}')]`, workspaceId],
        properties: {
          roleDefinitionId: `[subscriptionResourceId('Microsoft.Authorization/roleDefinitions', '${BUILTIN_ROLES["Key Vault Secrets User"]}')]`,
          principalId: principal,
          principalType: "ServicePrincipal",
        },
      });
    }
  }

  const outputs: Record<string, unknown> = {
    storageAccount: { type: "string", value: storageAccount },
    container: { type: "string", value: bronzeContainer },
    dataLakeUri: {
      type: "string",
      value: `https://${storageAccount}.dfs.core.windows.net/${bronzeContainer}`,
    },
  };
  if (keyVault) outputs["keyVault"] = { type: "string", value: keyVault };
  if (workspace) {
    outputs["synapseWorkspace"] = { type: "string", value: workspace };
    outputs["serverlessSqlEndpoint"] = {
      type: "string",
      value: `${workspace}-ondemand.sql.azuresynapse.net`,
    };
  }

  return {
    $schema: "https://schema.management.azure.com/schemas/2019-04-01/deploymentTemplate.json#",
    contentVersion: "1.0.0.0",
    parameters: {
      location: { type: "string", defaultValue: spec.region || "eastus" },
      ...(workspace ? {
        sqlAdministratorLogin: { type: "string", defaultValue: "deltaadmin" },
        sqlAdministratorLoginPassword: { type: "securestring", minLength: 16 },
      } : {}),
    },
    resources,
    outputs,
  };
}
