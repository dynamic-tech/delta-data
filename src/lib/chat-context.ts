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
 *  3. Fold everything older into a compact plain-text recap — split into
 *     labelled, chronologically ordered sections — that is prepended as the
 *     first user message, so earlier decisions stay available and the model
 *     can track where each earlier turn sits in the conversation.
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
/** Tool payload cap for turns older than the most recent few. */
export const MAX_OLD_TOOL_PAYLOAD_CHARS = 1_500;
/** Messages at the tail whose tool outputs keep the larger cap. */
export const FULL_TOOL_OUTPUT_MESSAGES = 3;
/** Recent messages that are never summarised away. */
export const KEEP_RECENT_MESSAGES = 16;
/** Character cap for each chunk of older history. */
export const MAX_RECAP_CHARS = 6_000;
/** Older messages grouped per labelled chunk, so earlier turns stay addressable. */
export const RECAP_CHUNK_MESSAGES = 12;
/**
 * Overall cap across all recap sections. When the joined sections exceed
 * this, the OLDEST sections are dropped first (never cut mid-section) and an
 * omission note records how many sections and messages were left out.
 */
export const MAX_TOTAL_RECAP_CHARS = 18_000;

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
export function compactMessage(message: ContextMessage, toolCap = MAX_TOOL_PAYLOAD_CHARS): ContextMessage {
  const parts = (message.parts ?? []).map((part) => {
    if (typeof part?.type !== "string") return part;
    if (part.type.startsWith("tool-")) {
      return {
        ...part,
        input: clampJson(part["input"], toolCap),
        output: clampJson(part["output"], toolCap),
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

/**
 * Compact, chunked recap of the messages that are not sent verbatim.
 *
 * Older history is split into labelled, chronologically ordered sections
 * ("CHUNK 1 of N (messages 1–12)", …) rather than one flat blob, so the
 * model can keep track of where each earlier turn sits in the conversation
 * and refer back to a specific section. Every chunk is individually
 * character-capped; chunks never reorder the underlying messages.
 */
export function summariseOlder(messages: ContextMessage[]): string {
  if (messages.length === 0) return "";

  // Group into fixed-size chunks, oldest first.
  const groups: { start: number; items: ContextMessage[] }[] = [];
  for (let i = 0; i < messages.length; i += RECAP_CHUNK_MESSAGES) {
    groups.push({ start: i + 1, items: messages.slice(i, i + RECAP_CHUNK_MESSAGES) });
  }

  const chunkText = (g: { start: number; items: ContextMessage[] }, idx: number): string => {
    const lines: string[] = [];
    let offset = 0;
    for (const m of g.items) {
      const body = plainText(m);
      offset += 1;
      if (!body) continue;
      const who = m.role === "user" ? "User" : m.role === "system" ? "System" : "Delta";
      lines.push(`  ${g.start + offset - 1}. ${who}: ${body}`);
    }
    const end = g.start + g.items.length - 1;
    const header =
      groups.length === 1
        ? `SECTION (messages ${g.start}–${end})`
        : `SECTION ${idx + 1} of ${groups.length} (messages ${g.start}–${end})`;
    let body = lines.join("\n");
    if (body.length > MAX_RECAP_CHARS) body = `…\n${body.slice(-MAX_RECAP_CHARS)}`;
    return `--- ${header} ---\n${body}`;
  };

  // Bound the total recap size: drop oldest sections first, never cut
  // mid-section, and say exactly what was omitted.
  const rendered = groups.map(chunkText);
  let droppedSections = 0;
  let droppedMessages = 0;
  while (rendered.length > 1 && rendered.join("\n").length > MAX_TOTAL_RECAP_CHARS) {
    rendered.shift();
    droppedSections += 1;
    droppedMessages += groups[droppedSections - 1]!.items.length;
  }
  if (droppedSections > 0) {
    rendered.unshift(
      `[…${droppedSections} earliest section${droppedSections === 1 ? "" : "s"} ` +
        `(${droppedMessages} messages) omitted for size; they remain in the stored transcript]`,
    );
  }
  const header =
    `EARLIER CONVERSATION HISTORY (${messages.length} older message${messages.length === 1 ? "" : "s"}, ` +
    `split into ${groups.length} labelled section${groups.length === 1 ? "" : "s"} so you can track and reference earlier turns; ` +
    `the full transcript is stored and can be quoted back to the user on request)`;
  return `${header}\n${rendered.join("\n")}`;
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
export type StoredSummary = {
  /** Compressed recap of every message up to and including `throughIndex`. */
  text: string;
  /** Count of leading messages the stored summary already covers. */
  coveredCount: number;
};

export function prepareContext(
  input: ContextMessage[],
  opts: { maxChars?: number; keepRecent?: number; summary?: StoredSummary | null } = {},
): PreparedContext {
  const maxChars = opts.maxChars ?? MAX_CONTEXT_CHARS;
  const keepRecent = Math.max(1, opts.keepRecent ?? KEEP_RECENT_MESSAGES);
  const source = input ?? [];
  const all = source.map((m, i) =>
    compactMessage(m, source.length - i <= FULL_TOOL_OUTPUT_MESSAGES ? MAX_TOOL_PAYLOAD_CHARS : MAX_OLD_TOOL_PAYLOAD_CHARS),
  );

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
    const summary = opts.summary;
    let recap: string;
    if (summary?.text && summary.coveredCount > 0 && summary.coveredCount <= older.length) {
      // Reuse the saved compressed summary; only recap what it doesn't cover yet.
      const rest = older.slice(summary.coveredCount);
      recap =
        `COMPRESSED SUMMARY OF EARLIER CONVERSATION (messages 1–${summary.coveredCount}; full transcript is stored)\n` +
        summary.text.slice(0, MAX_TOTAL_RECAP_CHARS) +
        (rest.length ? `\n${summariseOlder(rest)}` : "");
    } else {
      recap = summariseOlder(older);
    }
    if (recap) {
      messages.unshift({
        id: "context-recap",
        role: "user",
        parts: [{ type: "text", text: recap }],
      });
      used += recap.length;
    }
  }

  // Final size check: if still over budget, squeeze tool payloads hard and
  // drop the oldest kept messages (never the newest one).
  let total = messages.reduce((n, m) => n + messageChars(m), 0);
  const budget = maxChars + MAX_TOTAL_RECAP_CHARS * 2;
  if (total > budget) {
    for (let i = 0; i < messages.length - 1; i++) messages[i] = compactMessage(messages[i]!, 300);
    total = messages.reduce((n, m) => n + messageChars(m), 0);
    const recapFirst = messages[0]?.id === "context-recap" ? 1 : 0;
    while (total > budget && messages.length > recapFirst + 1) {
      const [removed] = messages.splice(recapFirst, 1);
      total -= messageChars(removed!);
    }
  }

  return { messages, summarised: older.length, chars: Math.max(used, total) };
}

function asText(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "[unserialisable]";
  }
}

/** True when an assistant message carries no visible text and no tool activity. */
export function isBlankMessage(message: ContextMessage): boolean {
  return !(message.parts ?? []).some((p) => {
    if (typeof p?.type !== "string") return false;
    if (p.type === "text") return typeof p.text === "string" && p.text.trim().length > 0;
    return p.type.startsWith("tool-") || p.type === "dynamic-tool" || p.type === "file";
  });
}

/**
 * Turns stored history into a plain, model-safe transcript for the next turn.
 *
 * Replaying past tool calls as structured function calls makes some models
 * (Gemini 3 in particular, which expects provider signatures on replayed
 * calls) return an empty reply once a thread has many of them. Earlier tool
 * activity is therefore rewritten as clearly labelled text records, stored
 * reasoning is dropped, and blank replies are skipped so they never teach the
 * model to answer with nothing. Tools still work normally inside the new turn.
 */
export function flattenForModel(messages: ContextMessage[]): ContextMessage[] {
  const out: ContextMessage[] = [];
  for (const m of messages ?? []) {
    const parts: ContextPart[] = [];
    for (const p of m.parts ?? []) {
      if (typeof p?.type !== "string") continue;
      if (p.type === "text") {
        if (typeof p.text === "string" && p.text.trim()) parts.push({ type: "text", text: p.text });
      } else if (p.type.startsWith("tool-") || p.type === "dynamic-tool") {
        const name = p.type === "dynamic-tool" ? String(p["toolName"] ?? "tool") : p.type.slice(5);
        const input = asText(p["input"]);
        const output = p["output"] !== undefined ? asText(p["output"]) : asText(p["errorText"]) || "no result recorded";
        parts.push({
          type: "text",
          text: `[Earlier tool record — ${name} was called with ${input || "{}"}; result: ${output}. This is history only; call the tool again to act now.]`,
        });
      } else if (p.type === "file") {
        parts.push(p);
      }
    }
    if (parts.length === 0) continue;
    if (m.role === "assistant" && !parts.some((p) => p.type === "text" && String(p.text ?? "").trim())) continue;
    out.push({ ...m, parts });
  }
  return out;
}
