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
  retryAfterMs?: number;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function retryAfterMs(res: Response, fallback: number) {
  const v = res.headers.get("retry-after");
  if (!v) return fallback;
  const seconds = Number(v);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(v);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : fallback;
}

function url(path: string, apiVersion?: string) {
  const full = path.startsWith("http") ? path : `${MGMT}${path}`;
  if (new URL(full).origin !== MGMT) throw new Error("Azure ARM requests must use https://management.azure.com.");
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

  const initialState = (body as { properties?: { provisioningState?: string } } | null)?.properties?.provisioningState;
  if (opts.waitForCompletion && isTerminal(initialState) && initialState?.toLowerCase() !== "succeeded") {
    return { ok: false, status: r.status, body: body as T, error: parseAzureError(body, r.status), correlationId };
  }
  const operationUrl = r.headers.get("azure-asyncoperation");
  const resourcePending = initialState && !isTerminal(initialState) && ["PUT", "PATCH"].includes(method.toUpperCase());
  const asyncUrl = operationUrl ?? r.headers.get("location") ?? (resourcePending ? url(path, opts.apiVersion) : null);
  if (opts.waitForCompletion && asyncUrl) {
    const deadline = Date.now() + (opts.timeoutMs ?? 10 * 60_000);
    let delay = retryAfterMs(r, 3000);
    while (Date.now() < deadline) {
      if (Date.now() + delay >= deadline) break;
      await sleep(delay);
      const pollResult = await armRequest<Record<string, unknown>>(token, "GET", new URL(asyncUrl, url(path, opts.apiVersion)).toString());
      if (!pollResult.ok) return { ...pollResult, body: pollResult.body as T, correlationId: pollResult.correlationId ?? correlationId };
      const pj = pollResult.body ?? {};
      const state = (pj["status"] ?? (pj["properties"] as Record<string, unknown> | undefined)?.["provisioningState"]) as string | undefined;
      if (state && isTerminal(state)) {
        if (state && state.toLowerCase() !== "succeeded") {
          return { ok: false, status: pollResult.status, body: pj as T, error: parseAzureError(pj), correlationId };
        }
        return { ok: true, status: pollResult.status, body: pj as T, error: null, correlationId };
      }
      if (!operationUrl && !resourcePending && !state && (pollResult.status === 200 || pollResult.status === 204)) {
        return { ok: true, status: pollResult.status, body: pollResult.body as T, error: null, correlationId };
      }
      delay = pollResult.retryAfterMs ?? Math.min(Math.max(delay, 1000) * 1.5, 15_000);
    }
    return {
      ok: false,
      status: 408,
      body: null,
      error: { code: "OperationTimedOut", message: "Azure did not finish the operation in time.", fix: "Check again shortly; the operation may still complete.", retryable: true },
      correlationId,
    };
  }
  return { ok: true, status: r.status, body: body as T, error: null, correlationId, ...(r.headers.has("retry-after") ? { retryAfterMs: retryAfterMs(r, 3000) } : {}) };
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
    if (link && new URL(link).origin !== MGMT) {
      return { ok: false, status: 502, body: null, error: { code: "InvalidNextLink", message: "Azure returned a paging URL outside the ARM endpoint.", fix: null, retryable: false }, correlationId: last.correlationId };
    }
    next = link ?? null;
  }
  if (next) return { ok: false, status: 502, body: null, error: { code: "IncompleteAzureList", message: `Azure returned more than ${maxPages} pages; the resource list is incomplete.`, fix: "Retry with a larger page limit.", retryable: true }, correlationId: last?.correlationId ?? null };
  return { ok: true, status: 200, body: { value: all }, error: null, correlationId: last?.correlationId ?? null };
}
