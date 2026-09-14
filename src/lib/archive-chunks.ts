/**
 * Pure helpers for the chunked conversation archive (v2).
 *
 * A thread's transcript is stored in object storage as:
 *   <scope>/<threadId>.json            — manifest (metadata + chunk index)
 *   <scope>/<threadId>/chunk-0001.json — up to CHUNK_SIZE messages
 *   <scope>/<threadId>/chunk-0002.json — ...
 *
 * Chunking keeps each stored object small enough to parse independently,
 * lets readers stream or partially reassemble long conversations, and keeps
 * every message a plain JSON object.
 */

export const CHUNK_SIZE = 50;

export type ArchivedMessage = {
  id: string;
  role: "user" | "assistant" | "system";
  parts: unknown[];
  createdAt?: string | null;
};

export type ArchiveChunk = {
  index: number;
  count: number;
  /** Object-storage path relative to the bucket, e.g. "<scope>/<threadId>/chunk-0001.json". */
  path: string;
};

export type ArchiveManifest = {
  version: 2;
  threadId: string;
  userId: string;
  workspaceId?: string | null;
  title?: string | null;
  updatedAt: string;
  messageCount: number;
  chunkSize: number;
  chunks: ArchiveChunk[];
};

export type ChunkFile = {
  index: number;
  threadId: string;
  messages: ArchivedMessage[];
};

/** Legacy single-file format. */
export type ConversationArchiveV1 = {
  version: 1;
  threadId: string;
  userId: string;
  workspaceId?: string | null;
  title?: string | null;
  updatedAt: string;
  messages: ArchivedMessage[];
};

export function manifestPath(scope: string, threadId: string) {
  return `${scope}/${threadId}.json`;
}

export function chunkPath(scope: string, threadId: string, index: number) {
  return `${scope}/${threadId}/chunk-${String(index).padStart(4, "0")}.json`;
}

/** Split messages into chunk descriptors + payloads. Deterministic. */
export function splitIntoChunks(
  scope: string,
  threadId: string,
  messages: ArchivedMessage[],
  chunkSize = CHUNK_SIZE,
): { chunks: ArchiveChunk[]; files: ChunkFile[] } {
  const chunks: ArchiveChunk[] = [];
  const files: ChunkFile[] = [];
  for (let i = 0; i < messages.length; i += chunkSize) {
    const index = files.length;
    const slice = messages.slice(i, i + chunkSize);
    chunks.push({ index, count: slice.length, path: chunkPath(scope, threadId, index) });
    files.push({ index, threadId, messages: slice });
  }
  return { chunks, files };
}

export function buildManifest(input: {
  threadId: string;
  userId: string;
  workspaceId?: string | null;
  title?: string | null;
  updatedAt: string;
  messageCount: number;
  chunks: ArchiveChunk[];
  chunkSize?: number;
}): ArchiveManifest {
  return {
    version: 2,
    threadId: input.threadId,
    userId: input.userId,
    workspaceId: input.workspaceId ?? null,
    title: input.title ?? null,
    updatedAt: input.updatedAt,
    messageCount: input.messageCount,
    chunkSize: input.chunkSize ?? CHUNK_SIZE,
    chunks: input.chunks,
  };
}

export function isManifest(value: unknown): value is ArchiveManifest {
  return (
    !!value &&
    typeof value === "object" &&
    (value as { version?: unknown }).version === 2 &&
    Array.isArray((value as { chunks?: unknown }).chunks)
  );
}

/** Reassemble a full message list from a manifest + its chunk payloads. */
export function assembleMessages(manifest: ArchiveManifest, files: ChunkFile[]): ArchivedMessage[] {
  const byIndex = new Map(files.map((f) => [f.index, f.messages]));
  const out: ArchivedMessage[] = [];
  for (const c of [...manifest.chunks].sort((a, b) => a.index - b.index)) {
    out.push(...(byIndex.get(c.index) ?? []));
  }
  return out;
}
