/**
 * YAML deployment output.
 *
 * The same DeploySpec that drives the Terraform project also produces
 * cloud-native YAML templates (CloudFormation / ARM / a Google Cloud
 * deployment manifest) plus a GitHub Actions workflow that applies them.
 * Pure functions so the regression suite can diff them byte-for-byte.
 */
import type { DeployFile, DeploySpec } from "./package";
import { defaultSynapseWorkspace, synapsePipelineName, synapsePublishCommands } from "@/lib/cloud/synapse-defs";
import { buildArmTemplate, buildCloudFormationTemplate, deploymentName } from "./templates";

/* --------------------------------- emitter -------------------------------- */

const PLAIN = /^[A-Za-z0-9_][A-Za-z0-9_.\-/]*$/;

function scalar(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean" || typeof value === "number") return String(value);
  const s = String(value);
  if (s === "") return '""';
  if (s.includes("\n")) return "";
  if (PLAIN.test(s) && !["true", "false", "null", "yes", "no", "on", "off"].includes(s.toLowerCase())) return s;
  return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Minimal, deterministic YAML serialiser for plain JSON-shaped values. */
export function toYaml(value: unknown, indent = 0): string {
  const pad = " ".repeat(indent);
  if (Array.isArray(value)) {
    if (value.length === 0) return `${pad}[]\n`;
    return value
      .map((item) => {
        if (item !== null && typeof item === "object") {
          const body = toYaml(item, indent + 2);
          return `${pad}-${body.slice(indent + 1)}`;
        }
        return `${pad}- ${scalar(item)}\n`;
      })
      .join("");
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return `${pad}{}\n`;
    return entries
      .map(([k, v]) => {
        if (typeof v === "string" && v.includes("\n")) {
          const block = v
            .split("\n")
            .map((line) => `${pad}  ${line}`)
            .join("\n");
          return `${pad}${k}: |-\n${block}\n`;
        }
        if (v !== null && typeof v === "object" && (Array.isArray(v) ? v.length > 0 : Object.keys(v).length > 0)) {
          return `${pad}${k}:\n${toYaml(v, indent + 2)}`;
        }
        return `${pad}${k}: ${scalar(v)}\n`;
      })
      .join("");
  }
  return `${pad}${scalar(value)}\n`;
}

function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "delta";
}

/* ---------------------------- cloud-native YAML --------------------------- */

function gcpManifest(spec: DeploySpec): Record<string, unknown> {
  return {
    apiVersion: "delta.dev/v1",
    kind: "DataPlatform",
    metadata: { name: slug(spec.projectName), project: spec.gcpProjectId ?? "REPLACE_WITH_PROJECT_ID", location: spec.region },
    spec: {
      storage: { bucket: spec.bucket, prefix: spec.prefix, uniformBucketLevelAccess: true },
      bigquery: {
        datasets: [
          spec.bronze.database,
          spec.silver?.database ?? null,
          spec.gold?.database ?? null,
        ].filter(Boolean),
        tables: [
          { dataset: spec.bronze.database, table: spec.bronze.table, layer: "bronze" },
          ...(spec.silver ? [{ dataset: spec.silver.database, table: spec.silver.table, layer: "silver" }] : []),
          ...(spec.gold ? [{ dataset: spec.gold.database, table: spec.gold.table, layer: "gold" }] : []),
        ],
      },
      schema: spec.columns.map((c) => ({ name: c.name, type: c.type })),
      transformations: spec.steps.map((s) => ({
        id: s.id,
        layer: s.layer,
        target: `${s.target.database}.${s.target.table}`,
        file: `yaml/sql/${s.id}_${s.target.table}.sql`,
      })),
      schedule: spec.scheduleCron ?? null,
    },
  };
}

/* -------------------------- GitHub Actions workflow ------------------------ */

export function buildActionsWorkflow(spec: DeploySpec): string {
  const name = deploymentName(spec);
  const common = {
    name: `Deploy ${spec.projectName} (${spec.provider.toUpperCase()})`,
    on: {
      push: { branches: ["main"], paths: ["yaml/**", ".github/workflows/deploy.yml"] },
      workflow_dispatch: {},
    },
  };

  if (spec.provider === "aws") {
    return toYaml({
      ...common,
      permissions: { contents: "read" },
      jobs: {
        deploy: {
          "runs-on": "ubuntu-latest",
          env: { AWS_REGION: spec.region },
          steps: [
            { uses: "actions/checkout@v4" },
            {
              name: "Configure AWS credentials",
              uses: "aws-actions/configure-aws-credentials@v4",
              with: {
                "aws-access-key-id": "${{ secrets.AWS_ACCESS_KEY_ID }}",
                "aws-secret-access-key": "${{ secrets.AWS_SECRET_ACCESS_KEY }}",
                "aws-region": spec.region,
              },
            },
            {
              name: "Deploy CloudFormation stack",
              run: `aws cloudformation deploy \\\n  --stack-name ${name} \\\n  --template-file yaml/cloudformation.yaml \\\n  --capabilities CAPABILITY_NAMED_IAM`,
            },
            ...spec.steps.map((s) => ({
              name: `Run ${s.layer} step ${s.id}`,
              run: `aws athena start-query-execution \\\n  --query-string "$(cat yaml/sql/${s.id}_${s.target.table}.sql)" \\\n  --query-execution-context Database=${s.target.database} \\\n  --result-configuration OutputLocation=s3://${spec.bucket}/athena-results/`,
            })),
          ],
        },
      },
    });
  }

  if (spec.provider === "gcp") {
    return toYaml({
      ...common,
      permissions: { contents: "read" },
      jobs: {
        deploy: {
          "runs-on": "ubuntu-latest",
          env: { GCP_PROJECT: spec.gcpProjectId ?? "${{ secrets.GCP_PROJECT_ID }}", GCP_LOCATION: spec.region },
          steps: [
            { uses: "actions/checkout@v4" },
            {
              name: "Authenticate to Google Cloud",
              uses: "google-github-actions/auth@v2",
              with: { credentials_json: "${{ secrets.GCP_SERVICE_ACCOUNT_KEY }}" },
            },
            { name: "Set up gcloud", uses: "google-github-actions/setup-gcloud@v2" },
            {
              name: "Create storage and datasets",
              run: `gcloud storage buckets create gs://${spec.bucket} --location="$GCP_LOCATION" --uniform-bucket-level-access || true\n${[
                spec.bronze.database,
                spec.silver?.database,
                spec.gold?.database,
              ]
                .filter(Boolean)
                .map((d) => `bq --location="$GCP_LOCATION" mk --dataset "$GCP_PROJECT:${d}" || true`)
                .join("\n")}`,
            },
            ...spec.steps.map((s) => ({
              name: `Run ${s.layer} step ${s.id}`,
              run: `bq query --use_legacy_sql=false --location="$GCP_LOCATION" < yaml/sql/${s.id}_${s.target.table}.sql`,
            })),
          ],
        },
      },
    });
  }

  const account = spec.azureAccount ?? slug(spec.projectName).replace(/-/g, "").slice(0, 24);
  const rg = spec.azureResourceGroup ?? `${slug(spec.projectName)}-rg`;
  return toYaml({
    ...common,
    permissions: { contents: "read" },
    jobs: {
      deploy: {
        "runs-on": "ubuntu-latest",
        env: {
          AZURE_RESOURCE_GROUP: rg,
          AZURE_LOCATION: spec.region || "eastus",
          AZURE_STORAGE_ACCOUNT: account,
          SYNAPSE_WS: defaultSynapseWorkspace(spec),
          SQL_ADMIN_PASSWORD: "${{ secrets.AZURE_SQL_ADMIN_PASSWORD }}",
        },
        steps: [
          { uses: "actions/checkout@v4" },
          { name: "Azure login", uses: "azure/login@v2", with: { creds: "${{ secrets.AZURE_CREDENTIALS }}" } },
          {
            name: "Create the resource group",
            run: 'az group create --name "$AZURE_RESOURCE_GROUP" --location "$AZURE_LOCATION"',
          },
          {
            name: "Deploy the ARM template",
            run: `az deployment group create \\\n  --resource-group "$AZURE_RESOURCE_GROUP" \\\n  --name ${name} \\\n  --template-file yaml/azuredeploy.yaml \\\n  --parameters sqlAdministratorLoginPassword="$SQL_ADMIN_PASSWORD"`,
          },
          {
            name: "Publish the Synapse pipeline",
            run: synapsePublishCommands(spec, "synapse").join("\n"),
          },
          {
            name: "Run the pipeline once",
            run: `az synapse pipeline create-run --workspace-name "$SYNAPSE_WS" --name ${synapsePipelineName(spec)}`,
          },
        ],
      },
    },
  });
}

/* -------------------------------- assembly -------------------------------- */

export function buildYamlProject(spec: DeploySpec): DeployFile[] {
  const files: DeployFile[] = [];
  if (spec.provider === "aws") {
    files.push({ filename: "yaml/cloudformation.yaml", content: toYaml(buildCloudFormationTemplate(spec)) });
  } else if (spec.provider === "azure") {
    const account = spec.azureAccount ?? slug(spec.projectName).replace(/-/g, "").slice(0, 24);
    files.push({
      filename: "yaml/azuredeploy.yaml",
      content: toYaml(
        buildArmTemplate(spec, {
          storageAccount: account,
          keyVault: spec.azureKeyVault ?? null,
          synapseWorkspace: defaultSynapseWorkspace(spec),
        }),
      ),
    });
  } else {
    files.push({ filename: "yaml/gcp-deployment.yaml", content: toYaml(gcpManifest(spec)) });
  }
  for (const step of spec.steps) {
    files.push({ filename: `yaml/sql/${step.id}_${step.target.table}.sql`, content: `${step.sql.trim()}\n` });
  }
  files.push({ filename: ".github/workflows/deploy.yml", content: buildActionsWorkflow(spec) });
  return files;
}

/** Repository secrets the generated workflow expects, for the setup guide. */
export function workflowSecrets(provider: DeploySpec["provider"]): Array<{ name: string; description: string }> {
  if (provider === "aws") {
    return [
      { name: "AWS_ACCESS_KEY_ID", description: "Access key of an IAM user allowed to create S3, Glue, Athena and IAM resources." },
      { name: "AWS_SECRET_ACCESS_KEY", description: "The matching secret access key." },
    ];
  }
  if (provider === "gcp") {
    return [
      { name: "GCP_SERVICE_ACCOUNT_KEY", description: "Full JSON key for a service account with BigQuery Admin and Storage Admin." },
      { name: "GCP_PROJECT_ID", description: "The Google Cloud project the resources are created in." },
    ];
  }
  return [
    {
      name: "AZURE_CREDENTIALS",
      description:
        'JSON from `az ad sp create-for-rbac --sdk-auth` for an app registration with Contributor and permission to assign roles on the resource group.',
    },
    { name: "AZURE_SQL_ADMIN_PASSWORD", description: "Strong SQL bootstrap password (at least 16 characters), stored only as a repository secret." },
  ];
}
