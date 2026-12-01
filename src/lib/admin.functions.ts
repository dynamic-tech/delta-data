import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

async function assertAdmin(userId: string) {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { data } = await supabaseAdmin
    .from("user_roles")
    .select("id")
    .eq("user_id", userId)
    .eq("role", "admin")
    .maybeSingle();
  if (!data) throw new Error("Admins only");
  return supabaseAdmin;
}

export const amIAdmin = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    try {
      await assertAdmin(context.userId);
      return { admin: true };
    } catch {
      return { admin: false };
    }
  });

export const listAgentErrors = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ userId: z.string().uuid().optional(), limit: z.number().int().optional() }).parse(d ?? {}))
  .handler(async ({ data, context }) => {
    const admin = await assertAdmin(context.userId);
    let q = admin
      .from("agent_errors")
      .select("id, user_id, thread_id, workspace_id, source, message, detail, created_at")
      .order("created_at", { ascending: false })
      .limit(Math.min(Math.max(data.limit ?? 200, 1), 1000));
    if (data.userId) q = q.eq("user_id", data.userId);
    const { data: rows, error } = await q;
    if (error) throw new Error(error.message);
    return (rows ?? []).map((r) => ({ ...r, detail: JSON.stringify(r.detail ?? {}) }));
  });

export const listAllUsers = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .handler(async ({ context }) => {
    const admin = await assertAdmin(context.userId);
    const out: Array<{
      id: string; email: string; methods: string[]; status: string;
      lastSignIn: string | null; createdAt: string; roles: string[];
    }> = [];
    const { data: roles } = await admin.from("user_roles").select("user_id, role");
    for (let page = 1; page <= 50; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
      if (error) throw new Error(error.message);
      for (const u of data.users) {
        const meta = (u.app_metadata ?? {}) as { providers?: string[]; provider?: string };
        const methods = meta.providers ?? (meta.provider ? [meta.provider] : []);
        const banned = u.banned_until && new Date(u.banned_until).getTime() > Date.now();
        out.push({
          id: u.id,
          email: u.email ?? u.phone ?? "(no email)",
          methods,
          status: banned ? "Suspended" : u.email_confirmed_at || u.phone_confirmed_at ? "Active" : "Unconfirmed",
          lastSignIn: u.last_sign_in_at ?? null,
          createdAt: u.created_at,
          roles: (roles ?? []).filter((r) => r.user_id === u.id).map((r) => r.role as string),
        });
      }
      if (data.users.length < 1000) break;
    }
    return out;
  });

const repoInput = z.object({ repo: z.string().min(3).max(200), page: z.number().int().optional() });

async function adminGithub(userId: string, repoText: string) {
  await assertAdmin(userId);
  const { listGithubAccounts, loadAccountToken } = await import("@/lib/github/token.server");
  const { parseRepo } = await import("@/lib/github/client.server");
  const accounts = await listGithubAccounts(userId);
  const first = accounts[0];
  if (!first) return { error: "Sign in to GitHub from the GitHub repositories page first." as const };
  const token = await loadAccountToken(first.id, userId);
  if (!token) return { error: "Your GitHub sign-in has expired — sign in again." as const };
  return { token, login: first.login, ...parseRepo(repoText) };
}

export const adminGithubIssues = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => repoInput.parse(d))
  .handler(async ({ data, context }) => {
    const gh = await adminGithub(context.userId, data.repo);
    if ("error" in gh) return { error: gh.error, items: [] };
    const { ghGet } = await import("@/lib/github/client.server");
    try {
      const raw = (await ghGet(gh.token, `/repos/${gh.owner}/${gh.repo}/issues?state=all&per_page=100&page=${data.page ?? 1}`)) as Array<Record<string, unknown>>;
      const items = raw
        .filter((i) => !i["pull_request"])
        .map((i) => ({
          number: i["number"] as number,
          title: i["title"] as string,
          state: i["state"] as string,
          url: i["html_url"] as string,
          author: ((i["user"] as { login?: string } | null)?.login) ?? "",
          comments: (i["comments"] as number) ?? 0,
          labels: ((i["labels"] as Array<{ name?: string }>) ?? []).map((l) => l.name ?? ""),
          updatedAt: i["updated_at"] as string,
        }));
      return { error: null, items };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "GitHub request failed", items: [] };
    }
  });

export const adminGithubCommits = createServerFn({ method: "GET" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => repoInput.parse(d))
  .handler(async ({ data, context }) => {
    const gh = await adminGithub(context.userId, data.repo);
    if ("error" in gh) return { error: gh.error, items: [] };
    const { ghGet } = await import("@/lib/github/client.server");
    try {
      const raw = (await ghGet(gh.token, `/repos/${gh.owner}/${gh.repo}/commits?per_page=100&page=${data.page ?? 1}`)) as Array<Record<string, unknown>>;
      const items = raw.map((c) => {
        const commit = c["commit"] as { message?: string; author?: { name?: string; date?: string } };
        return {
          sha: c["sha"] as string,
          message: commit.message ?? "",
          author: ((c["author"] as { login?: string } | null)?.login) ?? commit.author?.name ?? "",
          date: commit.author?.date ?? "",
          url: c["html_url"] as string,
        };
      });
      return { error: null, items };
    } catch (e) {
      return { error: e instanceof Error ? e.message : "GitHub request failed", items: [] };
    }
  });
