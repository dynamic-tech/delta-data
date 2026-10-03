import { describe, expect, it } from "vitest";
import {
  compactMessage,
  prepareContext,
  summariseOlder,
  MAX_TOOL_PAYLOAD_CHARS,
  type ContextMessage,
} from "@/lib/chat-context";

const msg = (i: number, role: "user" | "assistant" = "user"): ContextMessage => ({
  id: `m${i}`,
  role,
  parts: [{ type: "text", text: `message ${i}` }],
});

describe("chat context preparation", () => {
  it("keeps short conversations untouched", () => {
    const all = Array.from({ length: 5 }, (_, i) => msg(i));
    const out = prepareContext(all);
    expect(out.summarised).toBe(0);
    expect(out.messages.map((m) => m.id)).toEqual(["m0", "m1", "m2", "m3", "m4"]);
  });

  it("recaps older messages and keeps the recent ones verbatim", () => {
    const all = Array.from({ length: 60 }, (_, i) => msg(i, i % 2 ? "assistant" : "user"));
    const out = prepareContext(all, { keepRecent: 10 });
    expect(out.summarised).toBe(50);
    expect(out.messages).toHaveLength(11);
    expect(out.messages[0]!.id).toBe("context-recap");
    expect(out.messages.at(-1)!.id).toBe("m59");
  });

  it("truncates huge tool payloads", () => {
    const big = "x".repeat(50_000);
    const compacted = compactMessage({
      role: "assistant",
      parts: [{ type: "tool-profileDataset", input: { q: big }, output: { rows: big } }],
    });
    const size = JSON.stringify(compacted.parts).length;
    expect(size).toBeLessThan(MAX_TOOL_PAYLOAD_CHARS * 3);
    expect(JSON.stringify(compacted.parts)).toContain("truncated");
  });

  it("stays within the character budget even with heavy messages", () => {
    const heavy: ContextMessage[] = Array.from({ length: 40 }, (_, i) => ({
      id: `h${i}`,
      role: "assistant",
      parts: [{ type: "text", text: "y".repeat(20_000) }],
    }));
    const out = prepareContext(heavy, { maxChars: 50_000, keepRecent: 100 });
    // Verbatim budget plus the bounded, chunked recap (MAX_TOTAL_RECAP_CHARS)
    // plus a little slack for the recap header.
    expect(out.chars).toBeLessThanOrEqual(50_000 + 18_000 + 500);
    expect(out.messages.at(-1)!.id).toBe("h39");
    expect(out.summarised).toBeGreaterThan(0);
  });

  it("always keeps the newest message even when it alone exceeds the budget", () => {
    const all = [msg(0), { id: "last", role: "user" as const, parts: [{ type: "text", text: "z".repeat(5_000) }] }];
    const out = prepareContext(all, { maxChars: 100 });
    expect(out.messages.at(-1)!.id).toBe("last");
  });

  it("summary names both speakers and the tools used", () => {
    const recap = summariseOlder([
      msg(1),
      { role: "assistant", parts: [{ type: "text", text: "done" }, { type: "tool-estimateCost", output: {} }] },
    ]);
    expect(recap).toContain("User:");
    expect(recap).toContain("Delta:");
    expect(recap).toContain("estimateCost");
  });

  it("chunks long older history into labelled, ordered sections", () => {
    const many = Array.from({ length: 30 }, (_, i) => msg(i + 1));
    const recap = summariseOlder(many);
    expect(recap).toContain("SECTION 1 of 3 (messages 1–12)");
    expect(recap).toContain("SECTION 2 of 3 (messages 13–24)");
    expect(recap).toContain("SECTION 3 of 3 (messages 25–30)");
    // Chronological order preserved: message 1 appears before message 25.
    expect(recap.indexOf("1. User:")).toBeLessThan(recap.indexOf("25. User:"));
  });

  it("uses a single unnumbered section label for short history", () => {
    const recap = summariseOlder([msg(1), msg(2)]);
    expect(recap).toContain("SECTION (messages 1–2)");
    expect(recap).not.toContain("of 1");
  });

  it("caps the total recap size by dropping the oldest sections with a note", () => {
    const huge = Array.from({ length: 120 }, (_, i) => ({
      role: "user" as const,
      parts: [{ type: "text", text: `turn ${i + 1} ${"w".repeat(900)}` }],
    }));
    const recap = summariseOlder(huge);
    expect(recap.length).toBeLessThanOrEqual(18_000 + 600); // cap + header/note slack
    expect(recap).toContain("omitted for size");
    // The most recent older turns survive.
    expect(recap).toContain("turn 120");
  });
});

describe("very long conversations", () => {
  it("keeps a 500-message thread with heavy tool output under budget", () => {
    const all: ContextMessage[] = Array.from({ length: 500 }, (_, i) => ({
      id: `x${i}`,
      role: i % 2 ? "assistant" : "user",
      parts: [{ type: "text", text: `turn ${i} ${"q".repeat(800)}` }, { type: "tool-readRepoFile", output: "z".repeat(30_000) }],
    }));
    const out = prepareContext(all);
    expect(JSON.stringify(out.messages).length).toBeLessThan(180_000 + 40_000);
    expect(out.messages.at(-1)!.id).toBe("x499");
  });

  it("reuses a stored compressed summary", () => {
    const all = Array.from({ length: 60 }, (_, i) => msg(i));
    const out = prepareContext(all, { keepRecent: 10, summary: { text: "SAVED SUMMARY", coveredCount: 40 } });
    const recap = String(out.messages[0]!.parts[0]!.text);
    expect(recap).toContain("SAVED SUMMARY");
    expect(recap).toContain("message 45");
    expect(recap).not.toContain("message 5 ");
  });
});
