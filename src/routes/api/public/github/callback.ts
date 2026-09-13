import { createFileRoute } from "@tanstack/react-router";

/**
 * GitHub OAuth callback. The signed `state` carries the workspace, member and
 * repository chosen before the redirect, so nothing here trusts query input
 * other than the code itself.
 */
export const Route = createFileRoute("/api/public/github/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const back = (msg: string) => Response.redirect(`${url.origin}/github?github=${encodeURIComponent(msg)}`, 302);
        if (!code || !state) return back("GitHub did not return an authorization code.");

        try {
          const { openCredentials } = await import("@/lib/crypto/credentials.server");
          const sealed = JSON.parse(Buffer.from(state, "base64url").toString("utf8")) as unknown;
          const claims = openCredentials(sealed) as {
            userId?: string;
            workspaceId?: string;
            scope?: "workspace" | "user";
            owner?: string;
            repo?: string;
            label?: string;
            branch?: string;
            basePath?: string;
            exp?: number;
          };
          if (!claims.userId || !claims.workspaceId || !claims.owner || !claims.repo) return back("That GitHub link was invalid.");
          if (!claims.exp || claims.exp < Date.now()) return back("That GitHub link expired — start again.");

          const { exchangeOAuthCode, getRepo, getViewer } = await import("@/lib/github/client.server");
          const token = await exchangeOAuthCode(code, `${url.origin}/api/public/github/callback`);
          const [meta, viewer] = await Promise.all([getRepo(token, claims.owner, claims.repo), getViewer(token)]);
          if (!meta.canPush) return back(`Your GitHub account cannot write to ${meta.fullName}.`);

          const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
          const { data: row, error } = await supabaseAdmin
            .from("github_connections")
            .insert({
              workspace_id: claims.workspaceId,
              user_id: claims.userId,
              scope: claims.scope ?? "workspace",
              label: claims.label || meta.fullName,
              repo_owner: claims.owner,
              repo_name: claims.repo,
              default_branch: claims.branch || meta.defaultBranch,
              base_path: (claims.basePath ?? "delta").replace(/^\/+|\/+$/g, ""),
              auth_type: "oauth",
              account_login: viewer.login,
              status: "connected",
            })
            .select("id")
            .single();
          if (error || !row) return back(error?.message ?? "Could not save the repository.");

          const { saveGithubToken } = await import("@/lib/github/token.server");
          await saveGithubToken({
            connectionId: row.id as string,
            workspaceId: claims.workspaceId,
            userId: claims.userId,
            token,
          });
          return back(`Connected ${meta.fullName}`);
        } catch (err) {
          return back(err instanceof Error ? err.message : "GitHub sign-in failed.");
        }
      },
    },
  },
});
