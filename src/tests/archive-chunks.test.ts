import { describe, expect, it } from "vitest";
import {
  assembleMessages,
  buildManifest,
  chunkPath,
  isManifest,
  manifestPath,
  splitIntoChunks,
  type ArchivedMessage,
} from "@/lib/archive-chunks";

const msgs = (n: number): ArchivedMessage[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `m${i}`,
    role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
    parts: [{ type: "text", text: `message ${i}` }],
    createdAt: new Date(1700000000000 + i * 1000).toISOString(),
  }));

describe("chunked conversation archive", () => {
  it("paths are stable and padded", () => {
    expect(manifestPath("ws", "th")).toBe("ws/th.json");
    expect(chunkPath("ws", "th", 0)).toBe("ws/th/chunk-0000.json");
    expect(chunkPath("ws", "th", 12)).toBe("ws/th/chunk-0012.json");
  });

  it("splits messages into chunks of the requested size", () => {
    const { chunks, files } = splitIntoChunks("ws", "th", msgs(125), 50);
    expect(chunks.map((c) => c.count)).toEqual([50, 50, 25]);
    expect(files).toHaveLength(3);
    expect(files[0]!.messages[0]!.id).toBe("m0");
    expect(files[2]!.messages.at(-1)!.id).toBe("m124");
  });

  it("round-trips a full transcript in order", () => {
    const all = msgs(137);
    const { chunks, files } = splitIntoChunks("ws", "th", all, 20);
    const manifest = buildManifest({
      threadId: "th",
      userId: "u",
      workspaceId: "ws",
      updatedAt: "2026-01-01T00:00:00.000Z",
      messageCount: all.length,
      chunks,
    });
    expect(isManifest(manifest)).toBe(true);
    expect(manifest.messageCount).toBe(137);
    // shuffled chunk arrival must still reassemble in order
    const shuffled = [...files].reverse();
    expect(assembleMessages(manifest, shuffled).map((m) => m.id)).toEqual(all.map((m) => m.id));
  });

  it("handles an empty conversation", () => {
    const { chunks, files } = splitIntoChunks("ws", "th", []);
    expect(chunks).toEqual([]);
    expect(files).toEqual([]);
  });

  it("rejects legacy payloads as manifests", () => {
    expect(isManifest({ version: 1, messages: [] })).toBe(false);
  });
});
