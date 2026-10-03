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

import { createLoopGuardTransform, dedupeConsecutive, detectPromptEcho, scrubStoppedReply, ECHO_NOTICE, LOOP_NOTICE } from "@/lib/chat-guards";

const PROMPT = "The service principal already has user access administrator at the subscription level. Are you saying it needs it at the resource level as well?";

describe("prompt echo", () => {
  it("detects a reply that copies the prompt", () => {
    expect(detectPromptEcho(PROMPT + PROMPT, PROMPT)).toBe(true);
    expect(detectPromptEcho("No — subscription-level UAA is inherited by the resource group.", PROMPT)).toBe(false);
  });

  it("stops the stream before the echo is shown", async () => {
    let stopped = false;
    const t = createLoopGuardTransform({ userText: PROMPT })({ stopStream: () => { stopped = true; } });
    const writer = t.writable.getWriter();
    const out: string[] = [];
    const reading = (async () => {
      const r = t.readable.getReader();
      for (;;) { const { value, done } = await r.read(); if (done) break; out.push(String(value.text ?? "")); }
    })();
    for (const w of PROMPT.match(/.{1,10}/g)!) await writer.write({ type: "text-delta", text: w });
    await writer.close();
    await reading;
    expect(stopped).toBe(true);
    expect(out.join("")).toBe(ECHO_NOTICE);
  });

  it("passes normal replies through unchanged", async () => {
    const t = createLoopGuardTransform({ userText: PROMPT })({ stopStream: () => {} });
    const writer = t.writable.getWriter();
    const out: string[] = [];
    const reading = (async () => {
      const r = t.readable.getReader();
      for (;;) { const { value, done } = await r.read(); if (done) break; out.push(String(value.text ?? "")); }
    })();
    const reply = "No. A role granted at the subscription is inherited by every resource group under it.";
    for (const w of reply.match(/.{1,7}/g)!) await writer.write({ type: "text-delta", text: w });
    await writer.close();
    await reading;
    expect(out.join("")).toBe(reply);
  });
});

describe("duplicates and scrubbing", () => {
  it("collapses back-to-back identical user prompts", () => {
    const m = (id: string, role: string, text: string) => ({ id, role, parts: [{ type: "text", text }] });
    const out = dedupeConsecutive([m("1", "user", PROMPT), m("2", "user", PROMPT + " "), m("3", "assistant", "ok")]);
    expect(out.map((x) => x.id)).toEqual(["2", "3"]);
  });

  it("saves only the notice for a stopped reply", () => {
    const parts = scrubStoppedReply([{ type: "text", text: "loop loop loop" + LOOP_NOTICE }]);
    expect(JSON.stringify(parts)).not.toContain("loop loop");
  });
});
