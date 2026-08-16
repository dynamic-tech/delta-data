import { createFileRoute } from "@tanstack/react-router";

/**
 * Scheduler tick endpoint. Runs every pipeline whose next_run_at is due.
 * Protect with SCHEDULER_SECRET (header: x-scheduler-secret) when configured.
 */
export const Route = createFileRoute("/api/public/run-schedules")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const secret = process.env["SCHEDULER_SECRET"];
        if (secret && request.headers.get("x-scheduler-secret") !== secret) {
          return new Response("Unauthorized", { status: 401 });
        }
        const { runDuePipelines } = await import("@/lib/pipelines/runner.server");
        const result = await runDuePipelines();
        return Response.json(result, { headers: { "Cache-Control": "no-store" } });
      },
    },
  },
});
