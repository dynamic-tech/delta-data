import { CLOUD_RESOURCE_FIELDS } from "./naming";
/**
 * The exact credentials each cloud provider needs, split into what a data load
 * requires versus what direct provisioning (CloudFormation / ARM / BigQuery jobs)
 * requires. Pure module — shared by the connections UI and the tests.
 */

export type Provider = "aws" | "gcp" | "azure";

/** What a group of credentials unlocks. */
export type Capability = "load" | "deploy";

export type CredentialField = {
  key: string;
  label: string;
  /** Required within its group. */
  required?: boolean;
  secret?: boolean;
  textarea?: boolean;
  placeholder?: string;
  help?: string;
  /** Loose shape check; a mismatch warns, never blocks. */
  pattern?: RegExp;
  patternHint?: string;
  /** Filled in by Delta itself (never typed by the member); shown read-only. */
  computed?: boolean;
};

export type CredentialGroup = {
  id: string;
  title: string;
  capability: Capability;
  /** False when the whole group is optional (only needed for extra features). */
  requiredForCapability: boolean;
  description: string;
  /** Where in the provider console the user obtains these values. */
  where: string;
  fields: CredentialField[];
};

export type ProviderSpec = {
  provider: Provider;
  name: string;
  summary: string;
  docsUrl: string;
  groups: CredentialGroup[];
};

const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export const CREDENTIAL_SPECS: Record<Provider, ProviderSpec> = {
  aws: {
    provider: "aws",
    name: "Amazon Web Services",
    summary:
      "Delta signs its own requests with an IAM access key. The key needs S3 write access for loads, plus CloudFormation, Glue and Athena rights to provision tables for you.",
    docsUrl: "https://console.aws.amazon.com/iam/home#/security_credentials",
    groups: [
      {
        id: "iam",
        title: "IAM access key",
        capability: "load",
        requiredForCapability: true,
        description:
          "An IAM user (or role session) with s3:CreateBucket, s3:PutObject, s3:GetObject and s3:DeleteObject on the target bucket.",
        where: "IAM → Users → your user → Security credentials → Create access key",
        fields: [
          {
            key: "accessKeyId",
            label: "Access key ID",
            required: true,
            placeholder: "AKIAIOSFODNN7EXAMPLE",
            pattern: /^(AKIA|ASIA)[0-9A-Z]{16}$/,
            patternHint: "Usually starts with AKIA (long-lived) or ASIA (temporary session).",
          },
          {
            key: "secretAccessKey",
            label: "Secret access key",
            required: true,
            secret: true,
            help: "Shown only once when the key is created. Create a new key if you no longer have it.",
          },
          {
            key: "sessionToken",
            label: "Session token",
            secret: true,
            help: "Only for temporary ASIA… credentials from STS or SSO. Leave empty for a long-lived key.",
          },
          {
            key: "region",
            label: "Default region",
            required: true,
            placeholder: "us-east-1",
            help: "Where buckets, Glue databases and Athena workgroups are created.",
          },
          {
            key: "bucket",
            label: "Default S3 bucket",
            help: "Optional. Use a name without hyphens, such as deltalakeprod. Delta creates one when this is empty.",
          },
        ],
      },
      {
        id: "aws-deploy",
        title: "Provisioning permissions",
        capability: "deploy",
        requiredForCapability: false,
        description:
          "No extra credentials needed — the same access key is used for CloudFormation. Make sure its IAM policy allows cloudformation:CreateStack/UpdateStack/DescribeStacks, glue:*Database, glue:*Table and athena:StartQueryExecution.",
        where: "IAM → Users → Permissions → attach a policy with those actions",
        fields: [],
      },
    ],
  },

  gcp: {
    provider: "gcp",
    name: "Google Cloud",
    summary:
      "Delta authenticates as a service account using its JSON key, then calls Cloud Storage and BigQuery directly.",
    docsUrl: "https://console.cloud.google.com/iam-admin/serviceaccounts",
    
    groups: [
      {
        id: "service-account",
        title: "Service account key",
        capability: "load",
        requiredForCapability: true,
        description:
          "A service account with roles/storage.admin (or objectAdmin on the bucket) and roles/bigquery.dataEditor + roles/bigquery.jobUser on the project.",
        where: "IAM & Admin → Service accounts → your account → Keys → Add key → Create new key → JSON",
        fields: [
          {
            key: "serviceAccountJson",
            label: "Service account JSON key",
            required: true,
            secret: true,
            textarea: true,
            help: 'Paste the whole downloaded file. It must contain "client_email" and "private_key".',
          },
          {
            key: "projectId",
            label: "Project ID",
            required: true,
            placeholder: "my-analytics-project",
            help: 'Taken from the key file\'s "project_id" when you leave this empty.',
          },
          {
            key: "region",
            label: "Location",
            required: true,
            placeholder: "US",
            help: "BigQuery dataset and bucket location, e.g. US, EU or europe-west4.",
          },
          {
            key: "bucket",
            label: "Default Cloud Storage bucket",
            help: "Optional. Use a name without hyphens, such as deltalakeprod. Delta creates one when this is empty.",
          },
        ],
      },
      {
        id: "gcp-deploy",
        title: "Provisioning permissions",
        capability: "deploy",
        requiredForCapability: false,
        description:
          "No extra credentials needed — the same service account creates buckets, BigQuery datasets and query jobs. Enable the Cloud Storage and BigQuery APIs on the project first.",
        where: "APIs & Services → Enable APIs → Cloud Storage JSON API, BigQuery API",
        fields: [],
      },
    ],
  },

  azure: {
    provider: "azure",
    name: "Microsoft Azure",
    summary:
      "Use an app registration to provision Azure resources and obtain storage access through ARM, or an existing storage account key for storage-only loads.",
    docsUrl: "https://portal.azure.com/#view/Microsoft_AAD_RegisteredApps",
    groups: [
      {
        id: "storage",
        title: "Storage account access",
        capability: "load",
        requiredForCapability: true,
        description:
          "A Data Lake Storage Gen2 or general-purpose v2 storage account. Delta signs blob requests with the account key.",
        where: "Storage account → Security + networking → Access keys → Show key",
        fields: [
          {
            key: "storageAccount",
            label: "Storage account name",
            required: true,
            placeholder: "deltalakeprod",
            pattern: /^[a-z0-9]{3,24}$/,
            patternHint: "3–24 characters, lowercase letters and numbers only.",
          },
          {
            key: "storageAccountKey",
            label: "Storage account key",
            required: true,
            secret: true,
            help: "key1 or key2 from Access keys — a long base64 string ending in ==.",
          },
          {
            key: "container",
            label: "Default container",
            help: "Optional. Use a name without hyphens, such as bronze. Delta creates one when this is empty.",
          },
        ],
      },
      {
        id: "app-registration",
        title: "App registration (service principal)",
        capability: "deploy",
        requiredForCapability: true,
        description:
          "Register an application in Microsoft Entra ID and grant Contributor plus Role Based Access Control Administrator on the resource group. Delta can create ADLS Gen2 storage and obtain its access key through ARM. Existing workspaces also require Synapse permissions; a storage key alone only allows blob loads.",
        where:
          "Microsoft Entra ID → App registrations → New registration → Certificates & secrets → New client secret; then Resource group → Access control (IAM) → Add role assignment → Contributor",
        fields: [
          {
            key: "tenantId",
            label: "Directory (tenant) ID",
            required: true,
            placeholder: "00000000-0000-0000-0000-000000000000",
            pattern: GUID,
            patternHint: "A GUID from the app registration overview.",
          },
          {
            key: "clientId",
            label: "Application (client) ID",
            required: true,
            placeholder: "00000000-0000-0000-0000-000000000000",
            pattern: GUID,
            patternHint: "A GUID from the app registration overview.",
          },
          {
            key: "clientSecret",
            label: "Client secret value",
            required: true,
            secret: true,
            help: "The secret Value, not the Secret ID. It is only shown right after you create it.",
          },
          {
            key: "subscriptionId",
            label: "Subscription ID",
            required: true,
            placeholder: "00000000-0000-0000-0000-000000000000",
            pattern: GUID,
            patternHint: "Subscriptions → your subscription → Subscription ID.",
          },
          {
            key: "resourceGroup",
            label: "Resource group",
            required: true,
            placeholder: "rgdeltaanalytics",
            help: "Use a resource group name without hyphens. The service principal needs Contributor on this group; Delta deploys into it. Existing groups are not renamed automatically.",
          },
          {
            key: "servicePrincipalObjectId",
            label: "Service principal object ID",
            computed: true,
            pattern: GUID,
            patternHint: "A GUID Delta reads from the sign-in token.",
            help: "Filled in automatically when the credentials are saved and the sign-in succeeds. Roles in Azure must be granted to this object ID — not to the application (client) ID.",
          },
          {
            key: "sqlAdminPassword",
            label: "SQL bootstrap password",
            secret: true,
            help: "Optional strong password of at least 16 characters for an app-managed Synapse workspace. Otherwise Delta generates one in server memory. Pipelines authenticate with the workspace identity, not this password.",
          },
        ],
      },
    ],
  },
};

export type CapabilityStatus = {
  capability: Capability;
  ready: boolean;
  /** Groups that are optional for this capability are never blocking. */
  missing: { group: string; label: string }[];
};

export type CredentialAssessment = {
  provider: Provider;
  capabilities: CapabilityStatus[];
  /** Values that look malformed for their field. */
  warnings: { key: string; label: string; message: string }[];
};

function has(values: Record<string, string>, key: string) {
  return typeof values[key] === "string" && values[key].trim() !== "";
}

/** Grades entered values against the provider spec: what works, what is missing. */
export function assessCredentials(provider: Provider, values: Record<string, string>): CredentialAssessment {
  const spec = CREDENTIAL_SPECS[provider];
  const warnings: CredentialAssessment["warnings"] = [];

  for (const group of spec.groups) {
    for (const field of group.fields) {
      if (!has(values, field.key)) continue;
      const value = values[field.key].trim();
      if (CLOUD_RESOURCE_FIELDS.some((key) => key === field.key) && value.includes("-")) {
        warnings.push({ key: field.key, label: field.label, message: "Resource names cannot contain hyphens. Use a name without hyphens." });
      }
      if (field.pattern && !field.pattern.test(value)) {
        warnings.push({
          key: field.key,
          label: field.label,
          message: field.patternHint ?? "This does not look like the expected format.",
        });
      }
      if (field.key === "serviceAccountJson") {
        try {
          const parsed = JSON.parse(value) as { client_email?: string; private_key?: string };
          if (!parsed.client_email || !parsed.private_key) {
            warnings.push({
              key: field.key,
              label: field.label,
              message: 'The key file is missing "client_email" or "private_key".',
            });
          }
        } catch {
          warnings.push({ key: field.key, label: field.label, message: "This is not valid JSON." });
        }
      }
    }
  }

  const capabilities: CapabilityStatus[] = (["load", "deploy"] as Capability[]).map((capability) => {
    const missing: CapabilityStatus["missing"] = [];
    for (const group of spec.groups) {
      const relevant =
        group.capability === capability || (capability === "deploy" && group.capability === "load");
      if (!relevant || !group.requiredForCapability) continue;
      for (const field of group.fields) {
        if (field.required && !has(values, field.key)) {
          missing.push({ group: group.title, label: field.label });
        }
      }
    }
    // GCP project id can come from the key file itself.
    const filtered = missing.filter((m) => {
      if (provider === "azure" && m.group === "Storage account access" && ["tenantId", "clientId", "clientSecret", "subscriptionId", "resourceGroup"].every((key) => has(values, key))) return false;
      if (provider !== "gcp" || m.label !== "Project ID") return true;
      try {
        const parsed = JSON.parse(values["serviceAccountJson"] ?? "") as { project_id?: string };
        return !parsed.project_id;
      } catch {
        return true;
      }
    });
    return { capability, ready: filtered.length === 0, missing: filtered };
  });

  return { provider, capabilities, warnings };
}

export function requiredKeys(provider: Provider, capability: Capability): string[] {
  const spec = CREDENTIAL_SPECS[provider];
  const keys: string[] = [];
  for (const group of spec.groups) {
    const relevant = group.capability === capability || (capability === "deploy" && group.capability === "load");
    if (!relevant || !group.requiredForCapability) continue;
    for (const field of group.fields) if (field.required) keys.push(field.key);
  }
  return keys;
}
