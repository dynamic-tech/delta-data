/**
 * Encrypted storage for GitHub access tokens (server-only).
 *
 * Tokens are sealed with the same AES-256-GCM envelope used for cloud
 * credentials and are never returned to the browser.
 */
import { openCredentials, sealCredentials } from "@/lib/crypto/credentials.server";

export type GithubConnectionRow = {
  id: string;
  workspace_id: string;
  user_id: string;
  scope: "workspace" | "user";
  repo_owner: string;
  repo_name: string;
  default_branch: string;
  base_path: string;
  auth_type: "pat" | "oauth";
  label: string;
  account_id: string | null;
};

/** Save (or refresh) a user's signed-in GitHub account with its sealed token. */
export async function saveGithubAccount(args: {
  userId: string;
  githubUserId: number;
  login: string;
  avatarUrl: string | null;
  scopes: string;
  token: string;
}) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("github_accounts")
    .upsert(
      {
        user_id: args.userId,
        github_user_id: args.githubUserId,
        login: args.login,
        avatar_url: args.avatarUrl,
        scopes: args.scopes,
        payload: sealCredentials({ token: args.token }) as never,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id,github_user_id" },
    )
    .select("id")
    .single();
  if (error || !data) throw new Error(error?.message ?? "Could not save the GitHub account");
  return data.id as string;
}

/** The caller's own GitHub accounts — never includes the token. */
export async function listGithubAccounts(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data, error } = await supabaseAdmin
    .from("github_accounts")
    .select("id, login, avatar_url, scopes, updated_at")
    .eq("user_id", userId)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(error.message);
  return (data ?? []).map((a) => ({
    id: a.id as string,
    login: a.login as string,
    avatarUrl: a.avatar_url as string | null,
    scopes: (a.scopes as string | null) ?? "",
    updatedAt: a.updated_at as string,
  }));
}

/** Decrypted token for one of the caller's accounts (owner check enforced). */
export async function loadAccountToken(accountId: string, userId?: string): Promise<string | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  let q = supabaseAdmin.from("github_accounts").select("payload, user_id").eq("id", accountId);
  if (userId) q = q.eq("user_id", userId);
  const { data } = await q.maybeSingle();
  if (!data) return null;
  const opened = openCredentials(data.payload) as { token?: string };
  return opened.token ?? null;
}

export async function saveGithubToken(args: {
  connectionId: string;
  workspaceId: string;
  userId: string;
  token: string;
}) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.from("github_credentials").upsert(
    {
      connection_id: args.connectionId,
      workspace_id: args.workspaceId,
      user_id: args.userId,
      payload: sealCredentials({ token: args.token }) as never,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "connection_id" },
  );
  if (error) throw new Error(error.message);
}

/** Load a connection plus its decrypted token, enforcing workspace/personal scope. */
export async function loadGithubConnection(
  connectionId: string,
  scope: { workspaceId: string | null; userId: string },
): Promise<{ connection: GithubConnectionRow; token: string } | null> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data: conn } = await supabaseAdmin
    .from("github_connections")
    .select("*")
    .eq("id", connectionId)
    .maybeSingle();
  if (!conn) return null;
  const row = conn as unknown as GithubConnectionRow;
  if (scope.workspaceId && row.workspace_id !== scope.workspaceId) return null;
  if (row.scope === "user" && row.user_id !== scope.userId) return null;

  // Repositories linked to a signed-in GitHub account use that account's token.
  if (row.account_id) {
    const token = await loadAccountToken(row.account_id);
    if (token) return { connection: row, token };
  }

  const { data: cred } = await supabaseAdmin
    .from("github_credentials")
    .select("payload")
    .eq("connection_id", connectionId)
    .maybeSingle();
  if (!cred) return null;
  const opened = openCredentials(cred.payload) as { token?: string };
  if (!opened.token) return null;
  return { connection: row, token: opened.token };
}

export async function connectionsWithTokens(connectionIds: string[]): Promise<string[]> {
  if (connectionIds.length === 0) return [];
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("github_credentials")
    .select("connection_id")
    .in("connection_id", connectionIds);
  const ids = new Set((data ?? []).map((r) => r.connection_id as string));
  const { data: linked } = await supabaseAdmin
    .from("github_connections")
    .select("id, account_id")
    .in("id", connectionIds)
    .not("account_id", "is", null);
  for (const r of linked ?? []) ids.add(r.id as string);
  return [...ids];
}
