/**
 * Synapse artifact definitions (linked service, pipeline, trigger) as plain JSON.
 * Shared by the direct REST deploy and by the generated Terraform/YAML packages,
 * so a pipeline written either way lands in Synapse Studio identically.
 */
import type { DeploySpec } from "@/lib/deploy/package";
import { quoteIdent, serverlessSqlForStep } from "@/lib/pipelines/sql";

export const SERVERLESS_LINKED_SERVICE = "DeltaServerlessSql";

export type SynapseScript = { name: string; sql: string; type?: "Query" | "NonQuery" };

function slug(v: string) {
  return v.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

export function defaultSynapseWorkspace(spec: DeploySpec) {
  return spec.azureSynapseWorkspace || `${slug(spec.projectName)}-syn`.slice(0, 50);
}

export function synapsePipelineName(spec: DeploySpec) {
  return `delta_${slug(spec.projectName).replace(/-/g, "_")}`.slice(0, 60);
}

export function synapseTriggerName(spec: DeploySpec) {
  return `${synapsePipelineName(spec)}_trigger`.slice(0, 60);
}

export function synapseScriptsFor(spec: DeploySpec): SynapseScript[] {
  return [{ name: "bootstrap_bronze", sql: synapseBootstrapSql(spec), type: "NonQuery" }, ...spec.steps.map((s) => ({
    name: `${s.layer}_${s.target.table}`.replace(/[^A-Za-z0-9_ ]+/g, "_").slice(0, 55),
    sql: serverlessSqlForStep(s.sql, s.target),
    type: "NonQuery" as const,
  })), ...[spec.bronze, ...spec.steps.map((step) => step.target)].map((target, index) => ({
    name: `verify_data_${index + 1}`,
    sql: `SELECT TOP (1) * FROM ${quoteIdent("synapse", target.database)}.[dbo].${quoteIdent("synapse", target.table)};`,
    type: "Query" as const,
  }))];
}

export function synapseBootstrapSql(spec: DeploySpec) {
  if (spec.sourceFile && !/\.csv$/i.test(spec.sourceFile)) {
    throw new Error("The Synapse bronze loader currently requires CSV. Convert the uploaded file to CSV before deploying.");
  }
  const literal = (value: string) => value.replace(/'/g, "''");
  const ident = (value: string) => quoteIdent("synapse", value);
  const account = spec.azureAccount || slug(spec.projectName).replace(/-/g, "").slice(0, 24);
  const databases = [...new Set([spec.bronze.database, ...spec.steps.map((step) => step.target.database)])];
  const sourceName = `delta_lake_${spec.bronze.table}`;
  const path = [spec.prefix.replace(/^\/+|\/+$/g, ""), spec.bronze.table, spec.sourceFile ? encodeURIComponent(spec.sourceFile) : "*.csv"].filter(Boolean).join("/");
  const columns = spec.columns.map((column, index) => `  ${ident(column.name)} VARCHAR(8000) ${index + 1}`).join(",\n");
  const view = `CREATE VIEW [dbo].${ident(spec.bronze.table)} AS
SELECT * FROM OPENROWSET(
  BULK '${literal(path)}', DATA_SOURCE = '${literal(sourceName)}',
  FORMAT = 'CSV', PARSER_VERSION = '2.0', FIRSTROW = 2
) WITH (
${columns}
) AS raw;`;
  return `${databases.map((database) => `IF DB_ID(N'${literal(database)}') IS NULL EXEC(N'CREATE DATABASE ${literal(ident(database))} COLLATE Latin1_General_100_BIN2_UTF8');`).join("\n")}
USE ${ident(spec.bronze.database)};
IF NOT EXISTS (SELECT 1 FROM sys.database_scoped_credentials WHERE name = 'delta_workspace_identity')
  EXEC(N'CREATE DATABASE SCOPED CREDENTIAL [delta_workspace_identity] WITH IDENTITY = ''Managed Identity''');
IF NOT EXISTS (SELECT 1 FROM sys.external_data_sources WHERE name = '${literal(sourceName)}')
  EXEC(N'CREATE EXTERNAL DATA SOURCE ${literal(ident(sourceName))} WITH (LOCATION = ''https://${literal(account)}.blob.core.windows.net/${literal(spec.bucket)}'', CREDENTIAL = [delta_workspace_identity])');
IF OBJECT_ID(N'dbo.${literal(spec.bronze.table)}', 'V') IS NOT NULL DROP VIEW [dbo].${ident(spec.bronze.table)};
EXEC(N'${literal(view)}');`;
}

export function linkedServiceDef(workspace: string, database = "master") {
  return {
    name: SERVERLESS_LINKED_SERVICE,
    properties: {
      type: "AzureSqlDatabase",
      typeProperties: {
        server: `${workspace}-ondemand.sql.azuresynapse.net`,
        database,
        encrypt: "mandatory",
        trustServerCertificate: false,
        authenticationType: "SystemAssignedManagedIdentity",
      },
      connectVia: { referenceName: "AutoResolveIntegrationRuntime", type: "IntegrationRuntimeReference" },
    },
  };
}

export function pipelineDef(pipelineName: string, scripts: SynapseScript[]) {
  const nameOf = (script: SynapseScript, index: number) => `${script.name.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 48) || "step"}_${index + 1}`;
  const activities = scripts.map((s, i) => ({
    name: nameOf(s, i),
    type: "Script",
    ...(i > 0 ? { dependsOn: [{ activity: nameOf(scripts[i - 1]!, i - 1), dependencyConditions: ["Succeeded"] }] } : {}),
    linkedServiceName: { referenceName: SERVERLESS_LINKED_SERVICE, type: "LinkedServiceReference" },
    policy: { timeout: "0.02:00:00", retry: 1, retryIntervalInSeconds: 30 },
    typeProperties: { scripts: [{ type: s.type ?? "Query", text: s.sql }], scriptBlockExecutionTimeout: "02:00:00" },
  }));
  return {
    name: pipelineName,
    properties: { description: "Managed by Delta — medallion transformation steps", activities, annotations: ["delta"] },
  };
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function weekDaysFrom(dow: string): string[] {
  if (dow === "*" || dow === "?") return DAYS;
  return dow
    .split(",")
    .map((d) => DAYS[Number(d) % 7])
    .filter((d): d is string => Boolean(d));
}

export function triggerDef(triggerName: string, pipelineName: string, cron: string) {
  const fields = cron.trim().split(/\s+/);
  const [minute, hour, dom, month, dow] = fields;
  if (fields.length !== 5 || !/^\d+$/.test(minute ?? "") || Number(minute) > 59 || !/^\d+$/.test(hour ?? "") || Number(hour) > 23 || dom !== "*" || month !== "*" || !(dow === "*" || /^[0-7](,[0-7])*$/.test(dow ?? ""))) {
    throw new Error("The Synapse schedule supports a fixed minute/hour with daily or numeric weekly days (for example '0 6 * * *' or '0 6 * * 1,5'). This cron cannot be represented without changing its meaning.");
  }
  const everyDay = dom === "*" && dow === "*";
  const recurrence: Record<string, unknown> = {
    frequency: everyDay ? "Day" : "Week",
    interval: 1,
    startTime: "2024-01-01T00:00:00Z",
    timeZone: "UTC",
    schedule: {
      minutes: [Number(minute)],
      hours: [Number(hour)],
      ...(everyDay ? {} : { weekDays: weekDaysFrom(dow ?? "*") }),
    },
  };
  return {
    name: triggerName,
    properties: {
      type: "ScheduleTrigger",
      typeProperties: { recurrence },
      pipelines: [{ pipelineReference: { referenceName: pipelineName, type: "PipelineReference" }, parameters: {} }],
    },
  };
}

/** The Synapse JSON files a package ships, under the given folder. */
export function synapseArtifactFiles(spec: DeploySpec, dir: string) {
  const ws = defaultSynapseWorkspace(spec);
  const pipeline = synapsePipelineName(spec);
  const files = [
    { filename: `${dir}/linkedservice.json`, content: `${JSON.stringify(linkedServiceDef(ws), null, 2)}\n` },
    { filename: `${dir}/pipeline.json`, content: `${JSON.stringify(pipelineDef(pipeline, synapseScriptsFor(spec)), null, 2)}\n` },
  ];
  if (spec.scheduleCron) {
    files.push({
      filename: `${dir}/trigger.json`,
      content: `${JSON.stringify(triggerDef(synapseTriggerName(spec), pipeline, spec.scheduleCron), null, 2)}\n`,
    });
  }
  return files;
}

/** az CLI commands that publish the artifacts into the workspace (run after the workspace exists). */
export function synapsePublishCommands(spec: DeploySpec, dir: string, wsVar = "$SYNAPSE_WS") {
  const pipeline = synapsePipelineName(spec);
  const cmds = [
    `az synapse linked-service create --workspace-name "${wsVar}" --name ${SERVERLESS_LINKED_SERVICE} --file @${dir}/linkedservice.json`,
    `az synapse pipeline create --workspace-name "${wsVar}" --name ${pipeline} --file @${dir}/pipeline.json`,
  ];
  if (spec.scheduleCron) {
    const trig = synapseTriggerName(spec);
    cmds.push(
      `az synapse trigger create --workspace-name "${wsVar}" --name ${trig} --file @${dir}/trigger.json`,
      `az synapse trigger start --workspace-name "${wsVar}" --name ${trig}`,
    );
  }
  return cmds;
}
