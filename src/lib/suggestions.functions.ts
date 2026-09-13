import { createServerFn } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";
import { z } from "zod";

/** Deterministic fallback suggestions when the model is unavailable. */
function fallbackSuggestions(transcript: string): string[] {
  const t = transcript.toLowerCase();
  const out: string[] = [];
  if (!transcript.trim()) {
    return [
      "I have 40 GB of transactional CSV I need to serve to a BI dashboard.",
      "Design a medallion lakehouse on Azure for streaming clickstream data.",
      "Compare BigQuery vs Redshift vs Synapse for 2 TB and 30 analysts.",
    ];
  }
  if (t.includes("quality") || t.includes("null") || t.includes("duplicate"))
    out.push("Apply the safe cleaning steps and show me what changed.");
  if (t.includes("plan") || t.includes("architecture") || t.includes("medallion"))
    out.push("Generate the Terraform and CLI commands for this plan.");
  if (t.includes("cost") || t.includes("$"))
    out.push("Show me the cheapest option that still meets my query latency needs.");
  if (t.includes("load") || t.includes("bronze"))
    out.push("Build the silver and gold pipeline on top of this bronze table.");
  out.push("What are the trade-offs of the option you recommended?");
  out.push("Add data-quality checks for the key columns.");
  return out.slice(0, 4);
}

export const suggestPrompts = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d: unknown) => z.object({ threadId: z.string().uuid() }).parse(d))
  .handler(async ({ data, context }) => {
    const { data: rows } = await context.supabase
      .from("messages")
      .select("role, parts, created_at")
      .eq("thread_id", data.threadId)
      .order("created_at", { ascending: false })
      .limit(8);

    const ordered = (rows ?? []).slice().reverse();
    const transcript = ordered
      .map((m) => {
        const parts = Array.isArray(m.parts) ? (m.parts as Array<Record<string, unknown>>) : [];
        const text = parts
          .filter((p) => p["type"] === "text")
          .map((p) => String(p["text"] ?? ""))
          .join("\n");
        const tools = parts
          .filter((p) => String(p["type"] ?? "").startsWith("tool-"))
          .map((p) => String(p["type"]).replace(/^tool-/, ""));
        return `${m.role === "user" ? "User" : "Delta"}: ${text}${tools.length ? `\n[tools used: ${tools.join(", ")}]` : ""}`;
      })
      .join("\n\n")
      .slice(-6000);

    const apiKey = process.env["LOVABLE_API_KEY"];
    if (!apiKey || !transcript.trim()) return { suggestions: fallbackSuggestions(transcript) };

    try {
      const res = await fetch("https://ai.gateway.lovable.dev/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Lovable-API-Key": apiKey,
        },
        body: JSON.stringify({
          model: "google/gemini-2.5-flash-lite",
          messages: [
            {
              role: "system",
              content:
                "You suggest the user's next message in a data-engineering conversation with an expert agent (profiling, cleaning, star/snowflake schemas, medallion lakehouses, cross-cloud cost, live loads, pipelines, Terraform). Return ONLY a JSON array of 3 or 4 short first-person prompts the user could send next, each under 90 characters, specific to this conversation, no numbering, no markdown.",
            },
            { role: "user", content: `Conversation so far:\n\n${transcript}\n\nSuggest the user's next prompts.` },
          ],
          temperature: 0.4,
          max_tokens: 300,
        }),
      });
      if (!res.ok) return { suggestions: fallbackSuggestions(transcript) };
      const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const raw = json.choices?.[0]?.message?.content ?? "";
      const match = raw.match(/\[[\s\S]*\]/);
      const parsed = match ? (JSON.parse(match[0]) as unknown) : null;
      const list = Array.isArray(parsed)
        ? parsed.map((s) => String(s).trim()).filter((s) => s.length > 3 && s.length < 200)
        : [];
      return { suggestions: list.length ? list.slice(0, 4) : fallbackSuggestions(transcript) };
    } catch {
      return { suggestions: fallbackSuggestions(transcript) };
    }
  });
