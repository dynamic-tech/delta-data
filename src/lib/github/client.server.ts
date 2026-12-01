/**
 * Minimal GitHub REST client (server-only).
 *
 * Works with both a fine-grained/classic personal access token and an OAuth
 * access token — GitHub accepts either as a bearer credential.
 */
const API = "https://api.github.com";

export type RepoRef = { owner: string; repo: string; branch: string };

async function gh(token: string, path: string, init?: RequestInit) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      Authorization: `Bearer ${token}`,
      "User-Agent": "delta-data-agent",
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (!res.ok) {
    const message = (body as { message?: string } | null)?.message ?? res.statusText;
    if (res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0") {
      throw new Error("GitHub rate limit reached for this token — try again shortly.");
    }
    throw new Error(`GitHub request failed [${res.status}]: ${message}`);
  }
  return body;
}

export function parseRepo(input: string): { owner: string; repo: string } {
  const cleaned = input
    .trim()
    .replace(/^https?:\/\/(www\.)?github\.com\//i, "")
    .replace(/\.git$/i, "")
    .replace(/^\/+|\/+$/g, "");
  const [owner, repo] = cleaned.split("/");
  if (!owner || !repo) throw new Error("Use the owner/repository form, e.g. acme-data/warehouse.");
  return { owner, repo };
}

export async function getViewer(token: string) {
  const me = (await gh(token, "/user")) as { id?: number; login?: string; name?: string; avatar_url?: string };
  return { id: me.id ?? 0, login: me.login ?? "", name: me.name ?? "", avatarUrl: me.avatar_url ?? null };
}

export async function getRepo(token: string, owner: string, repo: string) {
  const r = (await gh(token, `/repos/${owner}/${repo}`)) as {
    full_name: string;
    default_branch: string;
    private: boolean;
    permissions?: { push?: boolean; pull?: boolean; admin?: boolean };
  };
  return {
    fullName: r.full_name,
    defaultBranch: r.default_branch,
    private: r.private,
    canPush: Boolean(r.permissions?.push || r.permissions?.admin),
    canPull: Boolean(r.permissions?.pull ?? true),
  };
}

export async function listRepos(token: string, limit = 50, page = 1) {
  const rows = (await gh(token, `/user/repos?per_page=${limit}&page=${page}&sort=updated&affiliation=owner,collaborator,organization_member`)) as Array<{
    full_name: string;
    default_branch: string;
    private: boolean;
    permissions?: { push?: boolean; admin?: boolean };
  }>;
  return rows.map((r) => ({
    fullName: r.full_name,
    defaultBranch: r.default_branch,
    private: r.private,
    canPush: Boolean(r.permissions?.push || r.permissions?.admin),
  }));
}

export type TreeEntry = { path: string; type: "blob" | "tree"; size: number | null };

/** Full recursive file list for a branch (GitHub caps very large trees). */
export async function listTree(token: string, ref: RepoRef): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
  const t = (await gh(token, `/repos/${ref.owner}/${ref.repo}/git/trees/${encodeURIComponent(ref.branch)}?recursive=1`)) as {
    tree?: Array<{ path: string; type: string; size?: number }>;
    truncated?: boolean;
  };
  return {
    entries: (t.tree ?? []).map((e) => ({
      path: e.path,
      type: e.type === "tree" ? "tree" : "blob",
      size: e.size ?? null,
    })),
    truncated: Boolean(t.truncated),
  };
}

export async function readFile(token: string, ref: RepoRef, path: string) {
  const r = (await gh(
    token,
    `/repos/${ref.owner}/${ref.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref.branch)}`,
  )) as { content?: string; encoding?: string; sha?: string; size?: number; type?: string };
  if (r.type !== "file" || typeof r.content !== "string") throw new Error(`${path} is not a file in this repository.`);
  const content = Buffer.from(r.content, (r.encoding as BufferEncoding) === "base64" ? "base64" : "utf8").toString("utf8");
  return { path, content, sha: r.sha ?? null, size: r.size ?? content.length };
}

async function shaOf(token: string, ref: RepoRef, path: string): Promise<string | null> {
  try {
    const r = (await gh(
      token,
      `/repos/${ref.owner}/${ref.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(ref.branch)}`,
    )) as { sha?: string };
    return r.sha ?? null;
  } catch {
    return null;
  }
}

/** Create or update one file on the branch. */
export async function writeFile(
  token: string,
  ref: RepoRef,
  path: string,
  content: string,
  message: string,
): Promise<{ path: string; committed: boolean; sha: string | null }> {
  const sha = await shaOf(token, ref, path);
  const res = (await gh(token, `/repos/${ref.owner}/${ref.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`, {
    method: "PUT",
    body: JSON.stringify({
      message,
      branch: ref.branch,
      content: Buffer.from(content, "utf8").toString("base64"),
      ...(sha ? { sha } : {}),
    }),
  })) as { content?: { sha?: string } };
  return { path, committed: true, sha: res.content?.sha ?? null };
}

/** Push a set of generated files, one commit per file (keeps failures isolated). */
export async function writeFiles(
  token: string,
  ref: RepoRef,
  files: Array<{ path: string; content: string }>,
  message: string,
) {
  const results: Array<{ path: string; ok: boolean; error?: string }> = [];
  for (const f of files) {
    try {
      await writeFile(token, ref, f.path, f.content, message);
      results.push({ path: f.path, ok: true });
    } catch (err) {
      results.push({ path: f.path, ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return results;
}

export async function exchangeOAuthCode(code: string, redirectUri: string) {
  const clientId = process.env["GITHUB_OAUTH_CLIENT_ID"];
  const clientSecret = process.env["GITHUB_OAUTH_CLIENT_SECRET"];
  if (!clientId || !clientSecret) throw new Error("GitHub sign-in is not configured for this app yet.");
  const res = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    body: JSON.stringify({ client_id: clientId, client_secret: clientSecret, code, redirect_uri: redirectUri }),
  });
  const body = (await res.json()) as { access_token?: string; scope?: string; error_description?: string; error?: string };
  if (!body.access_token) throw new Error(body.error_description ?? body.error ?? "GitHub did not return an access token.");
  return { token: body.access_token, scopes: body.scope ?? "" };
}

/** Read-only GET against the GitHub REST API (admin views). */
export async function ghGet(token: string, path: string) {
  return gh(token, path);
}
