/**
 * Context preparation for long conversations.
 *
 * The full transcript is always preserved (relational rows + chunked JSON
 * archive). This module only decides what is *sent to the model* on a given
 * turn, so a very long conversation never produces an oversized request that
 * stalls or times out.
 *
 * Strategy (deterministic, pure):
 *  1. Truncate very large tool outputs/inputs — they are the main size driver.
 *  2. Always keep the most recent messages verbatim.
 *  3. Fold everything older into a compact plain-text recap that is prepended
 *     as the first user message, so earlier decisions are still available.
 */

export type ContextPart = { type: string; text?: string; [k: string]: unknown };
export type ContextMessage = {
  id?: string;
  role: "user" | "assistant" | "system";
  parts: ContextPart[];
  [k: string]: unknown;
};

/** Approximate character budget for the whole conversation payload. */
export const MAX_CONTEXT_CHARS = 180_000;
/** Largest tool input/output kept verbatim, per part. */
export const MAX_TOOL_PAYLOAD_CHARS = 4_000;
/** Recent messages that are never summarised away. */
export const KEEP_RECENT_MESSAGES = 16;
/** Character cap for each chunk of older history. */
export const MAX_RECAP_CHARS = 6_000;
/** Older messages grouped per labelled chunk, so earlier turns stay addressable. */
export const RECAP_CHUNK_MESSAGES = 12;

function clampJson(value: unknown, max: number): unknown {
  if (value === null || value === undefined) return value;
  let text: string;
  try {
    text = typeof value === "string" ? value : JSON.stringify(value);
  } catch {
    return "[unserialisable]";
  }
  if (typeof text !== "string") return value;
  if (text.length <= max) return value;
  return `${text.slice(0, max)}\n…[truncated ${text.length - max} characters]`;
}

/** Shrink oversized tool payloads and long text blocks inside one message. */
export function compactMessage(message: ContextMessage): ContextMessage {
  const parts = (message.parts ?? []).map((part) => {
    if (typeof part?.type !== "string") return part;
    if (part.type.startsWith("tool-")) {
      return {
        ...part,
        input: clampJson(part["input"], MAX_TOOL_PAYLOAD_CHARS),
        output: clampJson(part["output"], MAX_TOOL_PAYLOAD_CHARS),
      };
    }
    if ((part.type === "text" || part.type === "reasoning") && typeof part.text === "string") {
      return part.text.length > MAX_TOOL_PAYLOAD_CHARS * 4
        ? { ...part, text: clampJson(part.text, MAX_TOOL_PAYLOAD_CHARS * 4) as string }
        : part;
    }
    return part;
  });
  return { ...message, parts };
}

export function messageChars(message: ContextMessage): number {
  try {
    return JSON.stringify(message.parts ?? []).length;
  } catch {
    return 0;
  }
}

function plainText(message: ContextMessage): string {
  const text = (message.parts ?? [])
    .filter((p) => p?.type === "text" && typeof p.text === "string")
    .map((p) => p.text as string)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  const tools = (message.parts ?? [])
    .filter((p) => typeof p?.type === "string" && p.type.startsWith("tool-"))
    .map((p) => (p.type as string).replace(/^tool-/, ""));
  const suffix = tools.length ? ` [used: ${[...new Set(tools)].join(", ")}]` : "";
  return `${text.slice(0, 400)}${suffix}`;
}

/** Compact recap of the messages that are not sent verbatim. */
export function summariseOlder(messages: ContextMessage[]): string {
  if (messages.length === 0) return "";
  const lines: string[] = [];
  for (const m of messages) {
    const body = plainText(m);
    if (!body) continue;
    lines.push(`${m.role === "user" ? "User" : m.role === "system" ? "System" : "Delta"}: ${body}`);
  }
  let recap = lines.join("\n");
  if (recap.length > MAX_RECAP_CHARS) recap = `…\n${recap.slice(-MAX_RECAP_CHARS)}`;
  return (
    `EARLIER CONVERSATION RECAP (${messages.length} older message${messages.length === 1 ? "" : "s"}, ` +
    `condensed; the full transcript is stored and can be quoted back to the user on request)\n${recap}`
  );
}

export type PreparedContext = {
  messages: ContextMessage[];
  /** Number of older messages folded into the recap. */
  summarised: number;
  /** Approximate character size of the prepared payload. */
  chars: number;
};

/**
 * Prepare a conversation for one model turn: compacted, budget-bounded, with a
 * recap standing in for anything older that had to be dropped.
 */
export function prepareContext(
  input: ContextMessage[],
  opts: { maxChars?: number; keepRecent?: number } = {},
): PreparedContext {
  const maxChars = opts.maxChars ?? MAX_CONTEXT_CHARS;
  const keepRecent = Math.max(1, opts.keepRecent ?? KEEP_RECENT_MESSAGES);
  const all = (input ?? []).map(compactMessage);

  const kept: ContextMessage[] = [];
  let used = 0;
  for (let i = all.length - 1; i >= 0; i--) {
    const m = all[i]!;
    const size = messageChars(m);
    const mustKeep = all.length - i <= 1; // always keep the newest message
    if (!mustKeep && (used + size > maxChars || kept.length >= keepRecent)) break;
    kept.unshift(m);
    used += size;
  }

  const older = all.slice(0, all.length - kept.length);
  const messages: ContextMessage[] = [...kept];
  if (older.length > 0) {
    const recap = summariseOlder(older);
    if (recap) {
      messages.unshift({
        id: "context-recap",
        role: "user",
        parts: [{ type: "text", text: recap }],
      });
      used += recap.length;
    }
  }

  return { messages, summarised: older.length, chars: used };
}
