import { describe, expect, it } from "vitest";
import {
  MAX_IDENTICAL_TOOL_CALLS,
  RepetitionWatcher,
  ToolCallGuard,
  classifyError,
  detectRepetition,
  guardTools,
  withRetry,
} from "@/lib/chat-guards";

const LOOP_SENTENCE = "I have updated the cloud connection retry the deployment step you previously attempted.";

describe("detectRepetition", () => {
  it("ignores normal prose", () => {
    const text = Array.from({ length: 12 }, (_, i) => `Step ${i}: profile the dataset and record the finding.`).join(" ");
    expect(detectRepetition(text).looping).toBe(false);
  });

  it("catches a repeated sentence loop", () => {
    const found = detectRepetition(LOOP_SENTENCE.repeat(20));
    expect(found.looping).toBe(true);
    expect(found.repeats ?? 0).toBeGreaterThanOrEqual(4);
  });

  it("catches a loop without sentence punctuation", () => {
    const found = detectRepetition("loading the bronze layer now ".repeat(60));
    expect(found.looping).toBe(true);
  });

  it("does not fire on short replies", () => {
    expect(detectRepetition(LOOP_SENTENCE).looping).toBe(false);
  });
});

describe("RepetitionWatcher", () => {
  it("trips once mid-stream and stays quiet afterwards", () => {
    const watcher = new RepetitionWatcher();
    let trips = 0;
    for (let i = 0; i < 60; i++) if (watcher.push(LOOP_SENTENCE).looping) trips += 1;
    expect(trips).toBe(1);
  });
});

describe("ToolCallGuard", () => {
  it("blocks identical repeated calls", () => {
    const guard = new ToolCallGuard();
    for (let i = 0; i < MAX_IDENTICAL_TOOL_CALLS; i++) {
      expect(guard.check("deployToProvider", { id: "a" }).allowed).toBe(true);
    }
    const blocked = guard.check("deployToProvider", { id: "a" });
    expect(blocked.allowed).toBe(false);
  });

  it("allows the same tool with different arguments", () => {
    const guard = new ToolCallGuard();
    guard.check("readRepoFile", { path: "a" });
    guard.check("readRepoFile", { path: "a" });
    expect(guard.check("readRepoFile", { path: "b" }).allowed).toBe(true);
  });

  it("caps how often one tool can run in a turn", () => {
    const guard = new ToolCallGuard();
    let blocked = false;
    for (let i = 0; i < 12; i++) {
      if (!guard.check("listDatasets", { i }).allowed) blocked = true;
    }
    expect(blocked).toBe(true);
  });
});

describe("classifyError", () => {
  it("marks credit exhaustion terminal", () => {
    const info = classifyError({ status: 402, message: "payment required" });
    expect(info.retryable).toBe(false);
    expect(info.message).toMatch(/credits/i);
  });

  it("marks rate limits and server errors retryable", () => {
    expect(classifyError({ status: 429 }).retryable).toBe(true);
    expect(classifyError({ status: 503 }).retryable).toBe(true);
  });

  it("keeps ordinary errors terminal and bounded", () => {
    const info = classifyError(new Error("x".repeat(5000)));
    expect(info.retryable).toBe(false);
    expect(info.message.length).toBeLessThanOrEqual(600);
  });
});

describe("withRetry", () => {
  it("retries transient failures then succeeds", async () => {
    let calls = 0;
    const value = await withRetry(
      async () => {
        calls += 1;
        if (calls < 2) throw { status: 503 };
        return "ok";
      },
      { delayMs: 1 },
    );
    expect(value).toBe("ok");
    expect(calls).toBe(2);
  });

  it("does not retry terminal failures", async () => {
    let calls = 0;
    await expect(
      withRetry(
        async () => {
          calls += 1;
          throw { status: 402 };
        },
        { delayMs: 1 },
      ),
    ).rejects.toBeTruthy();
    expect(calls).toBe(1);
  });
});

describe("guardTools", () => {
  it("turns a thrown tool error into a readable result", async () => {
    const tools = guardTools(
      { boom: { execute: async () => { throw new Error("provider exploded"); } } },
      new ToolCallGuard(),
    ) as Record<string, { execute: (i: unknown, e: unknown) => Promise<Record<string, unknown>> }>;
    const out = await tools.boom.execute({}, {});
    expect(out.error).toBe("provider exploded");
  });

  it("blocks the third identical call instead of running it", async () => {
    let runs = 0;
    const tools = guardTools(
      { work: { execute: async () => { runs += 1; return { ok: true }; } } },
      new ToolCallGuard(),
    ) as Record<string, { execute: (i: unknown, e: unknown) => Promise<Record<string, unknown>> }>;
    await tools.work.execute({ a: 1 }, {});
    await tools.work.execute({ a: 1 }, {});
    const third = await tools.work.execute({ a: 1 }, {});
    expect(runs).toBe(2);
    expect(third.blocked).toBe(true);
  });
});
