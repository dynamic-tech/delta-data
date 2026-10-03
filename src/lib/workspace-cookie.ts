/** Browser-side helpers for the active workspace the server reads. */
export const WORKSPACE_COOKIE_NAME = "delta_ws";
export const WORKSPACE_HEADER = "x-delta-workspace";
const STORAGE_KEY = "delta_ws";

export function setActiveWorkspaceCookie(workspaceId: string) {
  if (typeof document === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, workspaceId);
  } catch {
    /* storage unavailable */
  }
  const oneYear = 60 * 60 * 24 * 365;
  // SameSite=None; Secure so the cookie also survives inside framed previews.
  const secure = location.protocol === "https:" ? "; samesite=none; secure" : "; samesite=lax";
  document.cookie = `${WORKSPACE_COOKIE_NAME}=${encodeURIComponent(workspaceId)}; path=/; max-age=${oneYear}${secure}`;
}

export function readActiveWorkspaceCookie(): string | null {
  if (typeof document === "undefined") return null;
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (v) return v;
  } catch {
    /* storage unavailable */
  }
  for (const part of document.cookie.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === WORKSPACE_COOKIE_NAME) return decodeURIComponent(v.join("=")) || null;
  }
  return null;
}
