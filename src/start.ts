import { createStart, createMiddleware } from "@tanstack/react-start";

import { renderErrorPage } from "./lib/error-page";
import { attachSupabaseAuth } from "@/integrations/supabase/auth-attacher";
import { readActiveWorkspaceCookie, WORKSPACE_HEADER } from "@/lib/workspace-cookie";

const errorMiddleware = createMiddleware().server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    if (error != null && typeof error === "object" && "statusCode" in error) {
      throw error;
    }
    console.error(error);
    return new Response(renderErrorPage(), {
      status: 500,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
  }
});

// Send the active workspace with every server call; cookies can be blocked in framed previews.
const attachWorkspace = createMiddleware({ type: "function" }).client(async ({ next }) => {
  const id = readActiveWorkspaceCookie();
  return next({ headers: id ? { [WORKSPACE_HEADER]: id } : {} });
});

export const startInstance = createStart(() => ({
  functionMiddleware: [attachSupabaseAuth, attachWorkspace],
  requestMiddleware: [errorMiddleware],
}));
