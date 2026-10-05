import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

/**
 * Reads every table and view from the Synapse workspaces an Azure account can see,
 * and records them in the workspace catalog (with source and description) so the
 * pipeline builder can use them as sources.
 */
export const scanSynapseCatalog = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ connectionId: z.string().uuid(), workspace: z.string().min(1).max(64).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { data: conn } = await context.supabase
      .from("cloud_connections")
      .select("id, provider")
      .eq("id", data.connectionId)
      .maybeSingle();
    if (!conn || conn.provider !== "azure") throw new Error("Pick a saved Azure account first.");

    const { loadCredentials } = await import("@/lib/crypto/credentials.server");
    const cred = await loadCredentials(data.connectionId, { workspaceId: ws.id, userId: context.userId });
    if (!cred) throw new Error("No credentials stored for this Azure account yet.");
    const syn = await import("@/lib/cloud/synapse.server");
    const auth = syn.synapseAuthFrom(cred);
    if (!auth) throw new Error("This Azure account needs a tenant ID, client ID and client secret.");

    const workspaces = data.workspace
      ? [data.workspace]
      : await syn.listWorkspaces(auth, await syn.azureAccessToken(auth, "management"));
    const devToken = await syn.azureAccessToken(auth, "dev");
    const { LIST_DATABASES_SQL, buildObjectsSql, toCatalogEntry } = await import("@/lib/cloud/synapse-catalog");
    const { upsertCatalogObject } = await import("@/lib/catalog.server");

    const results: Array<{ workspace: string; tables: number; views: number; error?: string }> = [];
    for (const workspace of workspaces) {
      const target = { ...auth, workspace };
      try {
        const dbs = (await syn.runScriptQuery(target, devToken, LIST_DATABASES_SQL)).map((r) => String(r["name"]));
        const rows = dbs.length ? await syn.runScriptQuery(target, devToken, buildObjectsSql(dbs)) : [];
        const entries = rows.map((r) => toCatalogEntry(workspace, r as never));
        for (const e of entries) {
          await upsertCatalogObject({
            userId: context.userId,
            workspaceId: ws.id,
            provider: "azure",
            layer: e.layer,
            objectType: e.objectType,
            databaseName: e.database,
            tableName: e.schema === "dbo" ? e.name : `${e.schema}.${e.name}`,
            location: e.location,
            columns: e.columns,
            connectionId: data.connectionId,
            description: e.description,
            source: e.source,
            externalWorkspace: workspace,
          });
        }
        results.push({
          workspace,
          tables: entries.filter((e) => e.objectType === "table").length,
          views: entries.filter((e) => e.objectType === "view").length,
        });
      } catch (err) {
        results.push({ workspace, tables: 0, views: 0, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { workspaces: results };
  });
