import { describe, expect, it } from "vitest";
import { flattenForModel, isBlankMessage, type ContextMessage } from "@/lib/chat-context";

describe("flattenForModel", () => {
  it("turns past tool calls into text records and drops reasoning", () => {
    const msgs: ContextMessage[] = [
      { role: "user", parts: [{ type: "text", text: "deploy it" }] },
      {
        role: "assistant",
        parts: [
          { type: "reasoning", text: "thinking" },
          { type: "tool-deployToProvider", toolCallId: "c1", state: "output-available", input: { id: 1 }, output: { status: "failed" } },
          { type: "text", text: "It failed." },
        ],
      },
    ];
    const out = flattenForModel(msgs);
    expect(out).toHaveLength(2);
    expect(out[1]!.parts.every((p) => p.type === "text")).toBe(true);
    expect(out[1]!.parts[0]!.text).toContain("deployToProvider");
    expect(out[1]!.parts[0]!.text).toContain("failed");
  });

  it("skips blank assistant replies", () => {
    const out = flattenForModel([
      { role: "user", parts: [{ type: "text", text: "hi" }] },
      { role: "assistant", parts: [{ type: "text", text: " \n" }] },
    ]);
    expect(out).toHaveLength(1);
  });

  it("detects blank messages", () => {
    expect(isBlankMessage({ role: "assistant", parts: [{ type: "text", text: "\n" }] })).toBe(true);
    expect(isBlankMessage({ role: "assistant", parts: [{ type: "text", text: "ok" }] })).toBe(false);
    expect(isBlankMessage({ role: "assistant", parts: [{ type: "tool-x" }] })).toBe(false);
  });
});
