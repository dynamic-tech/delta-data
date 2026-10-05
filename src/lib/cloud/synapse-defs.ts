/**
 * Synapse artifact definitions (linked service, pipeline, trigger) as plain JSON.
 * Shared by the direct REST deploy and by the generated Terraform/YAML packages,
 * so a pipeline written either way lands in Synapse Studio identically.
 */
import type { DeploySpec } from "@/lib/deploy/package";

export const SERVERLESS_LINKED_SERVICE = "DeltaServerlessSql";

export type SynapseScript = { name: string; sql: string };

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
  return spec.steps.map((s) => ({
    name: `${s.layer}_${s.target.table}`.replace(/[^A-Za-z0-9_ ]+/g, "_").slice(0, 55),
    sql: s.sql,
  }));
}

export function linkedServiceDef(workspace: string, database = "master") {
  return {
    name: SERVERLESS_LINKED_SERVICE,
    properties: {
      type: "AzureSqlDatabase",
      typeProperties: {
        connectionString: `Server=tcp:${workspace}-ondemand.sql.azuresynapse.net,1433;Database=${database};Encrypt=True;TrustServerCertificate=False;Connection Timeout=60;`,
      },
      connectVia: { referenceName: "AutoResolveIntegrationRuntime", type: "IntegrationRuntimeReference" },
      authenticationType: "SystemAssignedManagedIdentity",
    },
  };
}

export function pipelineDef(pipelineName: string, scripts: SynapseScript[]) {
  const nameOf = (s: SynapseScript, i: number) => s.name.slice(0, 55) || `step_${i + 1}`;
  const activities = scripts.map((s, i) => ({
    name: nameOf(s, i),
    type: "Script",
    ...(i > 0 ? { dependsOn: [{ activity: nameOf(scripts[i - 1]!, i - 1), dependencyConditions: ["Succeeded"] }] } : {}),
    linkedServiceName: { referenceName: SERVERLESS_LINKED_SERVICE, type: "LinkedServiceReference" },
    policy: { timeout: "0.02:00:00", retry: 1, retryIntervalInSeconds: 30 },
    typeProperties: { scripts: [{ type: "Query", text: s.sql }], scriptBlockExecutionTimeout: "02:00:00" },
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
  const [minute, hour, dom, , dow] = cron.trim().split(/\s+/);
  const everyDay = dom === "*" && dow === "*";
  const recurrence: Record<string, unknown> = {
    frequency: everyDay ? "Day" : "Week",
    interval: 1,
    startTime: "2024-01-01T00:00:00Z",
    timeZone: "UTC",
    schedule: {
      minutes: [Number(minute) || 0],
      hours: [Number(hour) || 0],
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
