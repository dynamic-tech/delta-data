import { describe, expect, it } from "vitest";
import { hasDiagramHeader, prepareMermaid, quoteLabels } from "@/lib/mermaid-source";

describe("mermaid source clean-up", () => {
  it("strips code fences and a stray mermaid line", () => {
    expect(prepareMermaid("```mermaid\nflowchart LR\n  a --> b\n```")).toBe("flowchart LR\n  a --> b");
    expect(prepareMermaid("mermaid\nflowchart LR\n  a --> b")).toBe("flowchart LR\n  a --> b");
  });

  it("quotes labels containing punctuation", () => {
    expect(quoteLabels("  s1[silver (verified)]")).toBe('  s1["silver (verified)"]');
    expect(quoteLabels('  s1["already quoted (ok)"]')).toBe('  s1["already quoted (ok)"]');
    expect(quoteLabels("  s1[plain label]")).toBe("  s1[plain label]");
  });

  it("leaves style and comment lines untouched", () => {
    const line = "  style s1 stroke:#f87171,stroke-dasharray: 4 3";
    expect(quoteLabels(line)).toBe(line);
    expect(quoteLabels("  %% note: (x)")).toBe("  %% note: (x)");
  });

  it("removes emojis and smart quotes", () => {
    expect(prepareMermaid("flowchart LR\n  a[\u201cRaw\u201d \u{1f680}] --> b")).toContain('a["Raw" ]');
  });

  it("adds a header when missing", () => {
    expect(prepareMermaid("a --> b")).toBe("flowchart TD\na --> b");
    expect(hasDiagramHeader("sequenceDiagram\n A->>B: hi")).toBe(true);
  });

  it("returns empty for empty input", () => {
    expect(prepareMermaid("   ")).toBe("");
  });
});
