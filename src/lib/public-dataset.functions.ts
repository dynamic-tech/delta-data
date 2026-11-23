import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";
import { importPublicDatasetFor } from "./public-dataset.server";

export const importPublicDataset = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((data: unknown) => z.object({ url: z.string().url().optional(), name: z.string().min(1).max(180).optional(),
    description: z.string().max(2000).optional(), importId: z.string().uuid().optional(), threadId: z.string().uuid().optional() }).parse(data))
  .handler(async ({ data, context }) => importPublicDatasetFor(context.supabase, context.userId, null, data));