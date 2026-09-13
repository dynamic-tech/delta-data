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
};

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
  return (data ?? []).map((r) => r.connection_id as string);
}
