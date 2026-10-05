/**
 * Shared Azure Resource Manager HTTP helper: retries throttling/transient errors
 * honouring Retry-After, follows long-running operations (Azure-AsyncOperation /
 * Location), pages through nextLink, and returns structured errors with the
 * correlation id for support.
 */
import { isTerminal, parseAzureError, type AzureErrorInfo } from "./azure-model";

const MGMT = "https://management.azure.com";

export type ArmResult<T = Record<string, unknown>> = {
  ok: boolean;
  status: number;
  body: T | null;
  error: AzureErrorInfo | null;
  correlationId: string | null;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function retryAfterMs(res: Response, fallback: number) {
  const v = res.headers.get("retry-after");
  const n = v ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(n * 1000, 30_000) : fallback;
}

function url(path: string, apiVersion?: string) {
  const full = path.startsWith("http") ? path : `${MGMT}${path}`;
  if (!apiVersion || /[?&]api-version=/.test(full)) return full;
  return `${full}${full.includes("?") ? "&" : "?"}api-version=${apiVersion}`;
}

export async function armRequest<T = Record<string, unknown>>(
  token: string,
  method: string,
  path: string,
  opts: { apiVersion?: string; body?: unknown; maxAttempts?: number; waitForCompletion?: boolean; timeoutMs?: number } = {},
): Promise<ArmResult<T>> {
  const auth = token.startsWith("Bearer ") ? token : `Bearer ${token}`;
  const max = opts.maxAttempts ?? 3;
  let res: Response | null = null;
  for (let attempt = 1; attempt <= max; attempt++) {
    res = await fetch(url(path, opts.apiVersion), {
      method,
      headers: { authorization: auth, ...(opts.body !== undefined ? { "content-type": "application/json" } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    if ((res.status === 429 || res.status >= 500) && attempt < max) {
      await sleep(retryAfterMs(res, 1000 * 2 ** attempt + Math.random() * 500));
      continue;
    }
    break;
  }
  const r = res!;
  const correlationId = r.headers.get("x-ms-correlation-request-id");
  const text = await r.text().catch(() => "");
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = { error: { code: `HTTP${r.status}`, message: text.slice(0, 500) } };
  }
  if (!r.ok) return { ok: false, status: r.status, body: body as T, error: parseAzureError(body, r.status), correlationId };

  const asyncUrl = r.headers.get("azure-asyncoperation") ?? (r.status === 202 ? r.headers.get("location") : null);
  if (opts.waitForCompletion && asyncUrl) {
    const deadline = Date.now() + (opts.timeoutMs ?? 10 * 60_000);
    let delay = retryAfterMs(r, 3000);
    while (Date.now() < deadline) {
      await sleep(delay);
      const poll = await fetch(asyncUrl, { headers: { authorization: auth } });
      const pj = (await poll.json().catch(() => ({}))) as Record<string, unknown>;
      const state = (pj["status"] ?? (pj["properties"] as Record<string, unknown> | undefined)?.["provisioningState"]) as string | undefined;
      if (poll.status === 200 && (!state || isTerminal(state))) {
        if (state && state.toLowerCase() !== "succeeded") {
          return { ok: false, status: 200, body: pj as T, error: parseAzureError(pj), correlationId };
        }
        return { ok: true, status: 200, body: pj as T, error: null, correlationId };
      }
      delay = retryAfterMs(poll, Math.min(delay * 1.5, 15_000));
    }
    return {
      ok: false,
      status: 408,
      body: null,
      error: { code: "OperationTimedOut", message: "Azure did not finish the operation in time.", fix: "Check again shortly; the operation may still complete.", retryable: true },
      correlationId,
    };
  }
  return { ok: true, status: r.status, body: body as T, error: null, correlationId };
}

/** GETs every page of a list endpoint, following nextLink. */
export async function armList<T>(token: string, path: string, apiVersion: string, maxPages = 20): Promise<ArmResult<{ value: T[] }>> {
  const all: T[] = [];
  let next: string | null = path;
  let last: ArmResult<{ value?: T[]; nextLink?: string }> | null = null;
  for (let i = 0; next && i < maxPages; i++) {
    last = await armRequest<{ value?: T[]; nextLink?: string }>(token, "GET", next, { apiVersion: i === 0 ? apiVersion : undefined });
    if (!last.ok) return { ...last, body: null };
    all.push(...(last.body?.value ?? []));
    const link: string | undefined = last.body?.nextLink;
    if (link && new URL(link).hostname !== "management.azure.com") break;
    next = link ?? null;
  }
  return { ok: true, status: 200, body: { value: all }, error: null, correlationId: last?.correlationId ?? null };
}
