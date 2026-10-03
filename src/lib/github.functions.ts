import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

const DEPLOY_FORMAT = z.enum(["terraform", "yaml", "both"]);

/** Repositories visible in the active workspace (shared plus the caller's personal ones). */
export const listGithubRepos = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { data, error } = await context.supabase
      .from("github_connections")
      .select("id, label, repo_owner, repo_name, default_branch, base_path, scope, auth_type, account_login, status, user_id, last_synced_at")
      .eq("workspace_id", ws.id)
      .order("created_at", { ascending: false });
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    const { connectionsWithTokens } = await import("@/lib/github/token.server");
    const withTokens = await connectionsWithTokens(rows.map((r) => r.id as string));
    return {
      role: ws.role,
      workspaceName: ws.name,
      oauthAvailable: Boolean(process.env["GITHUB_OAUTH_CLIENT_ID"] && process.env["GITHUB_OAUTH_CLIENT_SECRET"]),
      limit: 10,
      counts: {
        workspace: rows.filter((r) => r.scope === "workspace").length,
        user: rows.filter((r) => r.scope === "user" && r.user_id === context.userId).length,
      },
      repos: rows.map((r) => ({
        id: r.id as string,
        label: r.label as string,
        repo: `${r.repo_owner}/${r.repo_name}`,
        branch: r.default_branch as string,
        basePath: r.base_path as string,
        scope: r.scope as "workspace" | "user",
        authType: r.auth_type as "pat" | "oauth",
        accountLogin: r.account_login as string | null,
        status: r.status as string,
        mine: r.user_id === context.userId,
        hasToken: withTokens.includes(r.id as string),
        lastSyncedAt: r.last_synced_at as string | null,
      })),
    };
  });

/** Save a repository connection authenticated with a personal access token. */
export const connectGithubRepo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        repo: z.string().min(3).max(200),
        token: z.string().min(20).max(500),
        label: z.string().min(1).max(80).optional(),
        branch: z.string().min(1).max(120).optional(),
        basePath: z.string().max(120).optional(),
        scope: z.enum(["workspace", "user"]).default("workspace"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceAdmin, requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws =
      data.scope === "workspace"
        ? await requireWorkspaceAdmin(context.supabase, context.userId)
        : await requireWorkspaceWrite(context.supabase, context.userId);

    const { parseRepo, getRepo, getViewer } = await import("@/lib/github/client.server");
    const { owner, repo } = parseRepo(data.repo);
    const [meta, viewer] = await Promise.all([getRepo(data.token, owner, repo), getViewer(data.token)]);
    if (!meta.canPush) {
      throw new Error(
        `This token can read ${meta.fullName} but cannot write to it. Give it Contents: Read and write (or the classic "repo" scope).`,
      );
    }

    const { data: row, error } = await context.supabase
      .from("github_connections")
      .insert({
        workspace_id: ws.id,
        user_id: context.userId,
        scope: data.scope,
        label: data.label?.trim() || meta.fullName,
        repo_owner: owner,
        repo_name: repo,
        default_branch: data.branch?.trim() || meta.defaultBranch,
        base_path: (data.basePath ?? "delta").replace(/^\/+|\/+$/g, ""),
        auth_type: "pat",
        account_login: viewer.login,
        status: "connected",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);

    const { saveGithubToken } = await import("@/lib/github/token.server");
    await saveGithubToken({ connectionId: row.id as string, workspaceId: ws.id, userId: context.userId, token: data.token });
    return { id: row.id as string, repo: meta.fullName, branch: data.branch || meta.defaultBranch, private: meta.private };
  });

/** Scopes requested when signing in: repo contents, workflow files, profile. */
const OAUTH_SCOPES = "repo workflow read:user";

/**
 * Start GitHub sign-in. Returns the GitHub authorize URL; the callback stores
 * the account's token encrypted for this user so it can be reused in any
 * workspace they belong to.
 */
export const startGithubOAuth = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ origin: z.string().url() }).parse(d))
  .handler(async ({ data, context }) => {
    const clientId = process.env["GITHUB_OAUTH_CLIENT_ID"];
    if (!clientId || !process.env["GITHUB_OAUTH_CLIENT_SECRET"]) {
      throw new Error("GitHub sign-in isn't set up for this app yet — an admin needs to add the GitHub OAuth app details.");
    }
    const { sealCredentials } = await import("@/lib/crypto/credentials.server");
    const sealed = sealCredentials({ userId: context.userId, exp: Date.now() + 15 * 60 * 1000 });
    const state = Buffer.from(JSON.stringify(sealed), "utf8").toString("base64url");
    const redirectUri = `${data.origin.replace(/\/+$/, "")}/api/public/github/callback`;
    const url = new URL("https://github.com/login/oauth/authorize");
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("scope", OAUTH_SCOPES);
    url.searchParams.set("state", state);
    url.searchParams.set("allow_signup", "false");
    return { url: url.toString(), redirectUri };
  });

/** GitHub accounts the caller has signed in with (usable in every workspace). */
export const listMyGithubAccounts = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const { listGithubAccounts } = await import("@/lib/github/token.server");
    return {
      oauthAvailable: Boolean(process.env["GITHUB_OAUTH_CLIENT_ID"] && process.env["GITHUB_OAUTH_CLIENT_SECRET"]),
      accounts: await listGithubAccounts(context.userId),
    };
  });

/** Repositories visible to one of the caller's GitHub accounts. */
export const listAccountRepos = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ accountId: z.string().uuid(), page: z.number().min(1).max(20).optional() }).parse(d))
  .handler(async ({ data, context }) => {
    const { loadAccountToken } = await import("@/lib/github/token.server");
    const token = await loadAccountToken(data.accountId, context.userId);
    if (!token) throw new Error("That GitHub account isn't available — sign in with GitHub again.");
    const { listRepos } = await import("@/lib/github/client.server");
    const repos = await listRepos(token, 100, data.page ?? 1);
    return { repos, hasMore: repos.length === 100 };
  });

/** Link a repository from a signed-in GitHub account to the active workspace. */
export const connectRepoFromAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        accountId: z.string().uuid(),
        repo: z.string().min(3).max(200),
        label: z.string().max(80).optional(),
        branch: z.string().max(120).optional(),
        basePath: z.string().max(120).optional(),
        scope: z.enum(["workspace", "user"]).default("workspace"),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceAdmin, requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws =
      data.scope === "workspace"
        ? await requireWorkspaceAdmin(context.supabase, context.userId)
        : await requireWorkspaceWrite(context.supabase, context.userId);
    const { loadAccountToken, listGithubAccounts } = await import("@/lib/github/token.server");
    const token = await loadAccountToken(data.accountId, context.userId);
    if (!token) throw new Error("That GitHub account isn't available — sign in with GitHub again.");
    const account = (await listGithubAccounts(context.userId)).find((a) => a.id === data.accountId);
    const { parseRepo, getRepo } = await import("@/lib/github/client.server");
    const { owner, repo } = parseRepo(data.repo);
    const meta = await getRepo(token, owner, repo);
    if (!meta.canPush) throw new Error(`Your GitHub account can read ${meta.fullName} but cannot write to it.`);

    const { data: existing } = await context.supabase
      .from("github_connections")
      .select("id")
      .eq("workspace_id", ws.id)
      .eq("repo_owner", owner)
      .eq("repo_name", repo)
      .eq("scope", data.scope)
      .maybeSingle();
    if (existing) throw new Error(`${meta.fullName} is already connected in this workspace.`);

    const { data: row, error } = await context.supabase
      .from("github_connections")
      .insert({
        workspace_id: ws.id,
        user_id: context.userId,
        scope: data.scope,
        label: data.label?.trim() || meta.fullName,
        repo_owner: owner,
        repo_name: repo,
        default_branch: data.branch?.trim() || meta.defaultBranch,
        base_path: (data.basePath ?? "delta").replace(/^\/+|\/+$/g, ""),
        auth_type: "oauth",
        account_login: account?.login ?? null,
        account_id: data.accountId,
        status: "connected",
      })
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return { id: row.id as string, repo: meta.fullName };
  });

/** Forget a signed-in GitHub account; repositories linked to it lose access. */
export const disconnectGithubAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ accountId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { error } = await supabaseAdmin
      .from("github_accounts")
      .delete()
      .eq("id", data.accountId)
      .eq("user_id", context.userId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const deleteGithubRepo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase.from("github_connections").delete().eq("id", data.id);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

/** Confirm the stored token still reads and writes the repository. */
export const verifyGithubRepo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ id: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { loadGithubConnection } = await import("@/lib/github/token.server");
    const loaded = await loadGithubConnection(data.id, { workspaceId: ws.id, userId: context.userId });
    if (!loaded) return { ok: false, steps: [{ step: "token", ok: false, message: "No access token is stored for this repository." }] };
    const { getRepo, listTree } = await import("@/lib/github/client.server");
    const steps: Array<{ step: string; ok: boolean; message: string }> = [];
    try {
      const meta = await getRepo(loaded.token, loaded.connection.repo_owner, loaded.connection.repo_name);
      steps.push({ step: "repository", ok: true, message: `${meta.fullName} (${meta.private ? "private" : "public"})` });
      steps.push({
        step: "write access",
        ok: meta.canPush,
        message: meta.canPush ? "The token can commit files." : "The token is read-only — add Contents: Read and write.",
      });
      const tree = await listTree(loaded.token, {
        owner: loaded.connection.repo_owner,
        repo: loaded.connection.repo_name,
        branch: loaded.connection.default_branch,
      });
      steps.push({ step: "branch", ok: true, message: `${loaded.connection.default_branch} · ${tree.entries.length} files listed` });
      return { ok: steps.every((s) => s.ok), steps };
    } catch (err) {
      steps.push({ step: "repository", ok: false, message: err instanceof Error ? err.message : String(err) });
      return { ok: false, steps };
    }
  });

/** File list (optionally filtered) for the connected repository. */
export const browseGithubRepo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ connectionId: z.string().uuid(), query: z.string().max(200).optional(), limit: z.number().min(1).max(500).optional() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { loadGithubConnection } = await import("@/lib/github/token.server");
    const loaded = await loadGithubConnection(data.connectionId, { workspaceId: ws.id, userId: context.userId });
    if (!loaded) throw new Error("That repository connection isn't available to you.");
    const { listTree } = await import("@/lib/github/client.server");
    const tree = await listTree(loaded.token, {
      owner: loaded.connection.repo_owner,
      repo: loaded.connection.repo_name,
      branch: loaded.connection.default_branch,
    });
    const q = data.query?.toLowerCase().trim();
    const entries = tree.entries
      .filter((e) => e.type === "blob")
      .filter((e) => !q || e.path.toLowerCase().includes(q))
      .slice(0, data.limit ?? 200);
    return { repo: `${loaded.connection.repo_owner}/${loaded.connection.repo_name}`, branch: loaded.connection.default_branch, truncated: tree.truncated, entries };
  });

export const readGithubFile = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ connectionId: z.string().uuid(), path: z.string().min(1).max(400) }).parse(d))
  .handler(async ({ data, context }) => {
    const { resolveWorkspace } = await import("@/lib/workspace.server");
    const ws = await resolveWorkspace(context.supabase, context.userId);
    const { loadGithubConnection } = await import("@/lib/github/token.server");
    const loaded = await loadGithubConnection(data.connectionId, { workspaceId: ws.id, userId: context.userId });
    if (!loaded) throw new Error("That repository connection isn't available to you.");
    const { readFile } = await import("@/lib/github/client.server");
    const file = await readFile(
      loaded.token,
      { owner: loaded.connection.repo_owner, repo: loaded.connection.repo_name, branch: loaded.connection.default_branch },
      data.path,
    );
    return { ...file, content: file.content.slice(0, 200_000) };
  });

/** Commit the generated deployment files (Terraform and/or YAML) into the repo. */
export const pushDeploymentToGithub = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        connectionId: z.string().uuid(),
        loadRunId: z.string().uuid().optional(),
        pipelineId: z.string().uuid().optional(),
        format: DEPLOY_FORMAT.default("terraform"),
        message: z.string().max(200).optional(),
      })
      .refine((v) => v.loadRunId || v.pipelineId, { message: "loadRunId or pipelineId is required" })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { pushDeployment } = await import("@/lib/github/sync.server");
    return pushDeployment({
      sb: context.supabase,
      userId: context.userId,
      workspaceId: ws.id,
      connectionId: data.connectionId,
      format: data.format,
      ...(data.loadRunId ? { loadRunId: data.loadRunId } : {}),
      ...(data.pipelineId ? { pipelineId: data.pipelineId } : {}),
      ...(data.message ? { message: data.message } : {}),
    });
  });

/** Pull the deployment files back out of the repository (optionally saving them to a plan). */
export const pullDeploymentFromGithub = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        connectionId: z.string().uuid(),
        path: z.string().max(200).optional(),
        planId: z.string().uuid().optional(),
        limit: z.number().min(1).max(60).optional(),
      })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { pullDeployment } = await import("@/lib/github/sync.server");
    return pullDeployment({
      sb: context.supabase,
      userId: context.userId,
      workspaceId: ws.id,
      connectionId: data.connectionId,
      ...(data.path ? { path: data.path } : {}),
      ...(data.planId ? { planId: data.planId } : {}),
      ...(data.limit ? { limit: data.limit } : {}),
    });
  });

/** Point a conversation at a repository so Delta can resolve file references. */
export const setThreadRepo = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z.object({ threadId: z.string().uuid(), connectionId: z.string().uuid().nullable() }).parse(d),
  )
  .handler(async ({ data, context }) => {
    const { error } = await context.supabase
      .from("threads")
      .update({ github_connection_id: data.connectionId })
      .eq("id", data.threadId);
    if (error) throw new Error(error.message);
    return { ok: true };
  });

export const getThreadRepo = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ threadId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: row } = await context.supabase
      .from("threads")
      .select("github_connection_id")
      .eq("id", data.threadId)
      .maybeSingle();
    return { connectionId: (row?.github_connection_id as string | null) ?? null };
  });
