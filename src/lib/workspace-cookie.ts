/** Browser-side helper for the active-workspace cookie the server reads. */
export const WORKSPACE_COOKIE_NAME = "delta_ws";

export function setActiveWorkspaceCookie(workspaceId: string) {
  if (typeof document === "undefined") return;
  const oneYear = 60 * 60 * 24 * 365;
  document.cookie = `${WORKSPACE_COOKIE_NAME}=${encodeURIComponent(workspaceId)}; path=/; max-age=${oneYear}; samesite=lax`;
}

export function readActiveWorkspaceCookie(): string | null {
  if (typeof document === "undefined") return null;
  for (const part of document.cookie.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === WORKSPACE_COOKIE_NAME) return decodeURIComponent(v.join("=")) || null;
  }
  return null;
}
