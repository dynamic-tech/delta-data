import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

/**
 * Builds the full Terraform project + CLI script for a completed live load
 * (and its generated medallion pipeline, when one exists).
 */
export const generateDeploymentPackage = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) =>
    z
      .object({
        loadRunId: z.string().uuid().optional(),
        pipelineId: z.string().uuid().optional(),
      })
      .refine((v) => v.loadRunId || v.pipelineId, { message: "loadRunId or pipelineId is required" })
      .parse(d),
  )
  .handler(async ({ data, context }) => {
    const { requireWorkspaceWrite } = await import("@/lib/workspace.server");
    const ws = await requireWorkspaceWrite(context.supabase, context.userId);
    const { buildDeployPackageFor } = await import("@/lib/deploy/build.server");
    return buildDeployPackageFor(context.supabase, context.userId, ws.id, data);
  });
