/**
 * Bi-directional GitHub sync for generated deployment files.
 *
 * push: build the deployment package (Terraform and/or YAML) and commit it
 *       under the connection's folder.
 * pull: read those files back out of the repository, optionally storing them
 *       as artifacts against a plan.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

type Client = SupabaseClient<Database>;
export type DeployFormat = "terraform" | "yaml" | "both";

function folder(basePath: string, projectName: string) {
  const project = projectName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "delta";
  const base = (basePath || "delta").replace(/^\/+|\/+$/g, "");
  return base ? `${base}/${project}` : project;
}

export async function pushDeployment(args: {
  sb: Client;
  userId: string;
  workspaceId: string;
  connectionId: string;
  format: DeployFormat;
  loadRunId?: string;
  pipelineId?: string;
  message?: string;
}) {
  const { loadGithubConnection } = await import("@/lib/github/token.server");
  const loaded = await loadGithubConnection(args.connectionId, { workspaceId: args.workspaceId, userId: args.userId });
  if (!loaded) throw new Error("That repository connection isn't available to you, or it has no access token stored.");

  const { buildDeployPackageFor } = await import("@/lib/deploy/build.server");
  const pkg = await buildDeployPackageFor(args.sb, args.userId, args.workspaceId, {
    ...(args.loadRunId ? { loadRunId: args.loadRunId } : {}),
    ...(args.pipelineId ? { pipelineId: args.pipelineId } : {}),
    format: args.format,
  });

  const dir = folder(loaded.connection.base_path, pkg.projectName);
  // The Actions workflow must sit at the repository root to be picked up.
  const files = pkg.files.map((f) => ({
    path: f.filename.startsWith(".github/") ? f.filename : `${dir}/${f.filename}`,
    content: f.content,
  }));

  const { writeFiles } = await import("@/lib/github/client.server");
  const results = await writeFiles(
    loaded.token,
    { owner: loaded.connection.repo_owner, repo: loaded.connection.repo_name, branch: loaded.connection.default_branch },
    files,
    args.message ?? `Delta: ${args.format} deployment for ${pkg.projectName}`,
  );

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin
    .from("github_connections")
    .update({ last_synced_at: new Date().toISOString(), status: "connected" })
    .eq("id", args.connectionId);

  const failed = results.filter((r) => !r.ok);
  return {
    repo: `${loaded.connection.repo_owner}/${loaded.connection.repo_name}`,
    branch: loaded.connection.default_branch,
    folder: dir,
    provider: pkg.provider,
    format: args.format,
    pushed: results.filter((r) => r.ok).map((r) => r.path),
    failed,
    ok: failed.length === 0,
    url: `https://github.com/${loaded.connection.repo_owner}/${loaded.connection.repo_name}/tree/${loaded.connection.default_branch}/${dir}`,
  };
}

export async function pullDeployment(args: {
  sb: Client;
  userId: string;
  workspaceId: string;
  connectionId: string;
  path?: string;
  planId?: string;
  limit?: number;
}) {
  const { loadGithubConnection } = await import("@/lib/github/token.server");
  const loaded = await loadGithubConnection(args.connectionId, { workspaceId: args.workspaceId, userId: args.userId });
  if (!loaded) throw new Error("That repository connection isn't available to you, or it has no access token stored.");

  const ref = {
    owner: loaded.connection.repo_owner,
    repo: loaded.connection.repo_name,
    branch: loaded.connection.default_branch,
  };
  const { listTree, readFile } = await import("@/lib/github/client.server");
  const prefix = (args.path ?? loaded.connection.base_path ?? "").replace(/^\/+|\/+$/g, "");
  const tree = await listTree(loaded.token, ref);
  const wanted = tree.entries
    .filter((e) => e.type === "blob")
    .filter((e) => !prefix || e.path === prefix || e.path.startsWith(`${prefix}/`))
    .filter((e) => /\.(tf|tfvars|ya?ml|sql|sh|md|json)$/i.test(e.path))
    .slice(0, args.limit ?? 40);

  const files: Array<{ path: string; content: string }> = [];
  for (const entry of wanted) {
    try {
      const f = await readFile(loaded.token, ref, entry.path);
      files.push({ path: f.path, content: f.content });
    } catch {
      /* skip unreadable blobs (submodules, symlinks, oversized files) */
    }
  }

  if (args.planId) {
    for (const f of files) {
      await args.sb.from("generated_artifacts").insert({
        plan_id: args.planId,
        user_id: args.userId,
        workspace_id: args.workspaceId,
        kind: f.path.endsWith(".sql") ? "sql_ddl" : "terraform",
        filename: `github/${f.path}`,
        content: f.content,
      });
    }
  }

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  await supabaseAdmin.from("github_connections").update({ last_synced_at: new Date().toISOString() }).eq("id", args.connectionId);

  return {
    repo: `${ref.owner}/${ref.repo}`,
    branch: ref.branch,
    prefix,
    savedToPlan: Boolean(args.planId),
    files,
  };
}
