/**
 * Shared builder for the deployment package. Used by the server function and by
 * the chat agent tool so both produce identical files.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { buildDeploymentPackage, type DeploySpec, type DeployStep } from "@/lib/deploy/package";
import type { Col } from "@/lib/pipelines/sql";
import { datasetSourceName } from "@/lib/public-dataset.server";

function toCols(raw: unknown): Col[] {
  const arr = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  return arr.map((c) => ({
    name: String(c["name"] ?? "col"),
    type: (String(c["type"] ?? "string") as Col["type"]) ?? "string",
  }));
}

type Dict = Record<string, unknown>;

export async function buildDeployPackageFor(
  sb: SupabaseClient<Database>,
  userId: string,
  workspaceId: string | null,
  data: { loadRunId?: string; pipelineId?: string; format?: "terraform" | "yaml" | "both" },
) {
    

    let provider: "aws" | "gcp" | "azure" = "aws";
    let region = "";
    let target: Dict = {};
    let datasetName = "dataset";
    let sourceFile: string | null = null;
    let bronze = { database: "delta_bronze", table: "dataset" };
    let columns: Col[] = [];
    let steps: DeployStep[] = [];
    let silver: { database: string; table: string } | null = null;
    let gold: { database: string; table: string } | null = null;
    let scheduleCron: string | null = null;
    let mergeKeys: string[] = [];
    let watermarkColumn: string | null = null;
    let planId: string | null = null;
    let connectionId: string | null = null;
    let azureConfig: Dict = {};
    let cloudConfig: Dict = {};

    if (data.loadRunId) {
      const { data: run, error } = await sb.from("load_runs").select("*").eq("id", data.loadRunId).single();
      if (error) throw new Error(error.message);
      if (run.status !== "succeeded") {
        throw new Error("Deployment code is generated from a successful live load. This run has not succeeded yet.");
      }
      provider = run.provider as DeploySpec["provider"];
      target = (run.target ?? {}) as Dict;
      planId = run.plan_id;
      connectionId = run.connection_id;
      bronze = {
        database: String(target["database"] ?? "delta_bronze"),
        table: String(target["table"] ?? "dataset"),
      };
      if (run.dataset_id) {
        const { data: ds } = await sb.from("datasets").select("name, storage_path").eq("id", run.dataset_id).maybeSingle();
        datasetName = ds?.name ?? datasetName;
        sourceFile = ds?.storage_path ? await datasetSourceName(sb, ds.storage_path) : null;
      }
      const { data: obj } = await sb
        .from("catalog_objects")
        .select("columns")
        .eq("run_id", run.id)
        .limit(1)
        .maybeSingle();
      columns = toCols(obj?.columns);
      // Pick up the medallion pipeline generated from this run, if any.
      const { data: pipes } = await sb
        .from("pipelines")
        .select("*")
        .eq("provider", provider)
        .order("created_at", { ascending: false })
        .limit(20);
      const match = (pipes ?? []).find((p) => {
        const cfg = (p.config ?? {}) as Dict;
        const b = cfg["bronze"] as { database?: string; table?: string } | undefined;
        return p.dataset_id === run.dataset_id && p.connection_id === run.connection_id && b?.database === bronze.database && b?.table === bronze.table;
      });
      if (match) {
        steps = (match.steps ?? []) as unknown as DeployStep[];
        const cfg = (match.config ?? {}) as Dict;
        azureConfig = (cfg["azure"] ?? {}) as Dict;
        cloudConfig = (cfg[provider] ?? {}) as Dict;
        silver = (cfg["silver"] as typeof silver) ?? null;
        gold = (cfg["gold"] as typeof gold) ?? null;
        scheduleCron = match.schedule_cron;
        mergeKeys = (match.merge_keys ?? []) as string[];
        watermarkColumn = match.watermark_column;
        if (columns.length === 0) columns = toCols(cfg["columns"]);
      }
    } else {
      const { data: pipe, error } = await sb.from("pipelines").select("*").eq("id", data.pipelineId!).single();
      if (error) throw new Error(error.message);
      provider = pipe.provider as DeploySpec["provider"];
      planId = pipe.plan_id;
      connectionId = pipe.connection_id;
      const cfg = (pipe.config ?? {}) as Dict;
      azureConfig = (cfg["azure"] ?? {}) as Dict;
      cloudConfig = (cfg[provider] ?? {}) as Dict;
      target = {
        bucket: cloudConfig["bucket"] ?? cfg["bucket"],
        prefix: cfg["prefix"],
        projectId: cloudConfig["projectId"] ?? cfg["projectId"],
        account: azureConfig["storageAccount"],
        resourceGroup: azureConfig["resourceGroup"],
      };
      bronze = (cfg["bronze"] as typeof bronze) ?? bronze;
      silver = (cfg["silver"] as typeof silver) ?? null;
      gold = (cfg["gold"] as typeof gold) ?? null;
      columns = toCols(cfg["columns"]);
      steps = (pipe.steps ?? []) as unknown as DeployStep[];
      scheduleCron = pipe.schedule_cron;
      mergeKeys = (pipe.merge_keys ?? []) as string[];
      watermarkColumn = pipe.watermark_column;
      datasetName = pipe.name;
      if (pipe.dataset_id) {
        const { data: ds } = await sb.from("datasets").select("name, storage_path").eq("id", pipe.dataset_id).maybeSingle();
        if (ds?.storage_path) sourceFile = await datasetSourceName(sb, ds.storage_path);
      }
    }

    if (connectionId) {
      const { data: conn } = await sb.from("cloud_connections").select("region").eq("id", connectionId).maybeSingle();
      region = conn?.region ?? "";
    }
    const DEFAULT_REGION: Record<string, string> = { aws: "us-east-1", gcp: "us", azure: "eastus" };
    const defaultRegion = DEFAULT_REGION[provider as string] ?? "us-east-1";
    region = String(target["region"] ?? region ?? "") || defaultRegion;

    if (columns.length === 0) throw new Error("No column schema is available for this target yet.");

    const spec: DeploySpec = {
      provider,
      projectName: datasetName,
      region,
      bucket: String(target["bucket"] ?? `delta${bronze.table.replace(/[^a-z0-9]/gi, "").toLowerCase()}`),
      prefix: String(target["prefix"] ?? "bronze"),
      bronze,
      silver,
      gold,
      columns,
      steps,
      scheduleCron,
      mergeKeys,
      watermarkColumn,
      sourceFile,
      gcpProjectId: (target["projectId"] as string | undefined) ?? (cloudConfig["projectId"] as string | undefined) ?? null,
      azureAccount: (target["account"] as string | undefined) ?? null,
      azureResourceGroup: (target["resourceGroup"] as string | undefined) ?? null,
      azureKeyVault: (azureConfig["keyVault"] as string | undefined) ?? null,
      azureSynapseWorkspace: (azureConfig["synapseWorkspace"] as string | undefined) ?? null,
    };

    if (provider === "gcp" && typeof target["warehouse"] === "string" && target["warehouse"].startsWith("bigquery:")) {
      spec.gcpProjectId = target["warehouse"].slice("bigquery:".length).split(".")[0];
    }

    if (provider === "azure" && typeof target["location"] === "string") {
      const location = new URL(target["location"]);
      if (location.protocol === "abfss:" && location.hostname.endsWith(".dfs.core.windows.net")) {
        spec.azureAccount = location.hostname.split(".")[0];
        spec.bucket = decodeURIComponent(location.username);
      }
    }
    if (provider === "azure" && !spec.azureAccount) {
      spec.azureAccount = (azureConfig["storageAccount"] as string | undefined) ?? null;
    }

    const files = buildDeploymentPackage(spec, data.format ?? "terraform");

    // Persist alongside the plan so the package is retrievable later.
    if (planId) {
      const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
      const ws = workspaceId
        ? { id: workspaceId }
        : await requireWorkspaceWrite(sb, userId);
      for (const f of files) {
        await sb.from("generated_artifacts").insert({
          plan_id: planId,
          user_id: userId,
          workspace_id: ws.id,
          kind: f.filename.endsWith(".sh") ? "terraform" : f.filename.endsWith(".sql") ? "sql_ddl" : "terraform",
          filename: f.filename,
          content: f.content,
        });
      }
    }

    return { provider, projectName: spec.projectName, files, scheduled: Boolean(scheduleCron), spec, connectionId, format: data.format ?? "terraform" };

}
