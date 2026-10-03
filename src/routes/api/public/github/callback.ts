import { createFileRoute } from "@tanstack/react-router";

/**
 * GitHub OAuth callback. The sealed `state` names the Delta user who started
 * sign-in; nothing else from the query is trusted besides the code. The token
 * is stored encrypted against that user so any of their workspaces can reuse it.
 * Runs in a popup: it posts the result to the opener and closes, and falls
 * back to a redirect when opened as a full page.
 */
function finish(origin: string, ok: boolean, message: string, accountId?: string) {
  const payload = JSON.stringify({ type: "delta-github-oauth", ok, message, accountId: accountId ?? null });
  const fallback = `${origin}/github?github=${encodeURIComponent(message)}`;
  const html = `<!doctype html><meta charset="utf-8"><title>GitHub</title>
<body style="font-family:system-ui;background:#0b1424;color:#eef6fc;display:grid;place-items:center;height:100vh">
<p>${ok ? "Signed in to GitHub — you can close this window." : "GitHub sign-in failed."}</p>
<script>
(function(){var d=${payload};try{if(window.opener){window.opener.postMessage(d,${JSON.stringify(origin)});window.close();return;}}catch(e){}
location.replace(${JSON.stringify(fallback)});})();
</script></body>`;
  return new Response(html, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export const Route = createFileRoute("/api/public/github/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url);
        const code = url.searchParams.get("code");
        const state = url.searchParams.get("state");
        const ghError = url.searchParams.get("error_description") ?? url.searchParams.get("error");
        if (ghError) return finish(url.origin, false, ghError);
        if (!code || !state) return finish(url.origin, false, "GitHub did not return an authorization code.");

        try {
          const { openCredentials } = await import("@/lib/crypto/credentials.server");
          const sealed = JSON.parse(Buffer.from(state, "base64url").toString("utf8")) as unknown;
          const claims = openCredentials(sealed) as { userId?: string; exp?: number };
          if (!claims.userId) return finish(url.origin, false, "That GitHub link was invalid.");
          if (!claims.exp || claims.exp < Date.now()) return finish(url.origin, false, "That GitHub link expired — start again.");

          const { exchangeOAuthCode, getViewer } = await import("@/lib/github/client.server");
          const { token, scopes } = await exchangeOAuthCode(code, `${url.origin}/api/public/github/callback`);
          const viewer = await getViewer(token);
          if (!viewer.id) return finish(url.origin, false, "GitHub did not identify the account.");

          const { saveGithubAccount } = await import("@/lib/github/token.server");
          const accountId = await saveGithubAccount({
            userId: claims.userId,
            githubUserId: viewer.id,
            login: viewer.login,
            avatarUrl: viewer.avatarUrl,
            scopes,
            token,
          });
          return finish(url.origin, true, `Signed in as ${viewer.login}`, accountId);
        } catch (err) {
          return finish(url.origin, false, err instanceof Error ? err.message : "GitHub sign-in failed.");
        }
      },
    },
  },
});
