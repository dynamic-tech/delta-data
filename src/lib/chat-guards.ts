/**
 * Loop and error guards for the agent conversation.
 *
 * Complex threads can degenerate in three ways:
 *  1. the model repeats the same sentence forever inside one reply,
 *  2. it calls the same tool with the same input over and over,
 *  3. a transient provider/tool error is retried without limit.
 *
 * Everything here is pure and unit-tested; the chat route wires it in.
 */

export const MAX_SENTENCE_REPEATS = 4;
export const MIN_TEXT_BEFORE_CHECK = 600;
export const CHECK_EVERY_CHARS = 400;
export const MAX_IDENTICAL_TOOL_CALLS = 2;
export const MAX_CALLS_PER_TOOL = 8;
export const MAX_TOTAL_TOOL_CALLS = 40;
export const MAX_TOOL_ATTEMPTS = 3;

export type Repetition = {
  looping: boolean;
  phrase?: string;
  repeats?: number;
};

function normalise(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/**
 * Detects a runaway reply: the same sentence emitted many times, or a tail that
 * repeats the same block of characters back to back (loops without punctuation).
 */
export function detectRepetition(text: string): Repetition {
  if (text.length < MIN_TEXT_BEFORE_CHECK) return { looping: false };

  const sentences = text
    .split(/(?<=[.!?])\s*/)
    .map(normalise)
    .filter((s) => s.length >= 20);
  const counts = new Map<string, number>();
  for (const s of sentences) counts.set(s, (counts.get(s) ?? 0) + 1);
  for (const [phrase, repeats] of counts) {
    if (repeats >= MAX_SENTENCE_REPEATS) return { looping: true, phrase, repeats };
  }

  // Character-level tail repetition (e.g. no sentence punctuation at all).
  const tail = normalise(text.slice(-4000));
  for (let size = 20; size <= 400; size += 1) {
    if (tail.length < size * 3) break;
    const unit = tail.slice(-size);
    let repeats = 1;
    let cursor = tail.length - size;
    while (cursor - size >= 0 && tail.slice(cursor - size, cursor) === unit) {
      repeats += 1;
      cursor -= size;
    }
    if (repeats >= 3) return { looping: true, phrase: unit, repeats };
  }

  return { looping: false };
}

/** Tracks text deltas and reports when the reply has started looping. */
export class RepetitionWatcher {
  private text = "";
  private lastChecked = 0;
  private tripped = false;

  push(delta: string): Repetition {
    if (this.tripped) return { looping: false };
    this.text += delta;
    if (this.text.length - this.lastChecked < CHECK_EVERY_CHARS) return { looping: false };
    this.lastChecked = this.text.length;
    const found = detectRepetition(this.text);
    if (found.looping) this.tripped = true;
    return found;
  }

  get chars(): number {
    return this.text.length;
  }
}

export type ToolGuardVerdict = { allowed: true } | { allowed: false; reason: string };

/** Blocks repeated identical tool calls and runaway tool usage inside one turn. */
export class ToolCallGuard {
  private bySignature = new Map<string, number>();
  private byName = new Map<string, number>();
  private total = 0;

  check(name: string, input: unknown): ToolGuardVerdict {
    let signature = name;
    try {
      signature = `${name}:${JSON.stringify(input ?? {})}`;
    } catch {
      signature = `${name}:unserialisable`;
    }
    const sameInput = (this.bySignature.get(signature) ?? 0) + 1;
    const sameTool = (this.byName.get(name) ?? 0) + 1;
    this.bySignature.set(signature, sameInput);
    this.byName.set(name, sameTool);
    this.total += 1;

    if (this.total > MAX_TOTAL_TOOL_CALLS) {
      return {
        allowed: false,
        reason:
          "Tool budget for this turn is used up. Summarise what you have so far and ask the user how to proceed instead of calling more tools.",
      };
    }
    if (sameInput > MAX_IDENTICAL_TOOL_CALLS) {
      return {
        allowed: false,
        reason: `You already called ${name} with these exact arguments ${MAX_IDENTICAL_TOOL_CALLS} times and it did not resolve the problem. Do not repeat it — explain what is blocking you and ask the user a direct question, or change the arguments.`,
      };
    }
    if (sameTool > MAX_CALLS_PER_TOOL) {
      return {
        allowed: false,
        reason: `You have called ${name} ${MAX_CALLS_PER_TOOL} times in this turn. Stop retrying it and report the result or ask the user for a decision.`,
      };
    }
    return { allowed: true };
  }
}

export type ClassifiedError = {
  status?: number;
  retryable: boolean;
  message: string;
};

/** Turns any thrown value into a bounded, user-safe description. */
export function classifyError(err: unknown): ClassifiedError {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err);
  const text = (raw ?? "Unknown error").slice(0, 600);
  const statusFromObject =
    typeof err === "object" && err !== null && "status" in err && typeof (err as { status: unknown }).status === "number"
      ? (err as { status: number }).status
      : undefined;
  const statusFromText = /\b(400|401|402|403|404|408|409|429|500|502|503|504)\b/.exec(text)?.[1];
  const status = statusFromObject ?? (statusFromText ? Number(statusFromText) : undefined);

  if (status === 402)
    return { status, retryable: false, message: "The AI usage credits for this workspace are exhausted. Ask the owner to top them up." };
  if (status === 403)
    return { status, retryable: false, message: "This request was blocked by workspace policy or a usage limit." };
  if (status === 401)
    return { status, retryable: false, message: "The AI service credentials are not valid — this is a configuration problem." };
  if (status === 429)
    return { status, retryable: true, message: "The AI service is rate limiting requests. Waiting briefly before trying again." };
  if (status && status >= 500)
    return { status, retryable: true, message: `The service returned a temporary error (${status}).` };
  if (/timed? ?out|ETIMEDOUT|ECONNRESET|fetch failed|network/i.test(text))
    return { status, retryable: true, message: "A network call timed out. Retrying once." };
  return { status, retryable: false, message: text };
}

export async function withRetry<T>(
  run: () => Promise<T>,
  options: { attempts?: number; delayMs?: number; onRetry?: (info: ClassifiedError, attempt: number) => void } = {},
): Promise<T> {
  const attempts = options.attempts ?? MAX_TOOL_ATTEMPTS;
  const base = options.delayMs ?? 250;
  let last: ClassifiedError | undefined;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await run();
    } catch (err) {
      last = classifyError(err);
      if (!last.retryable || attempt === attempts) throw err;
      options.onRetry?.(last, attempt);
      await new Promise((r) => setTimeout(r, base * attempt));
    }
  }
  throw new Error(last?.message ?? "Tool failed");
}

export const LOOP_NOTICE =
  "\n\n---\n\nI stopped this reply because it started repeating itself. Here is where things stand: the last step did not complete cleanly. Tell me how you'd like to proceed, or ask me to retry that step and I'll take a different approach.";

export type StreamPart = { type: string; text?: string; delta?: string; [key: string]: unknown };

/**
 * streamText transform that ends the reply as soon as it starts looping, leaving
 * the user with a readable note instead of an endless wall of repeated text.
 */
export const ECHO_NOTICE =
  "I started repeating your message back instead of answering, so I stopped. Please send it again, or rephrase it, and I'll answer directly.";

function normaliseForEcho(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

/**
 * True when a reply opens by copying the user's own message (an echo loop).
 * Short prompts are ignored so legitimate quoting of a word or two is fine.
 */
export function detectPromptEcho(reply: string, userText: string): boolean {
  const u = normaliseForEcho(userText);
  if (u.length < 24) return false;
  const r = normaliseForEcho(reply);
  const probe = u.slice(0, Math.min(u.length, 80));
  return r.startsWith(probe);
}

/** Drops consecutive messages from the same role with identical text. */
export function dedupeConsecutive<T extends { role: string; parts?: unknown[] }>(messages: T[]): T[] {
  const textOf = (m: T) =>
    normaliseForEcho(
      ((m.parts ?? []) as Array<{ type?: string; text?: string }>)
        .filter((p) => p?.type === "text")
        .map((p) => p.text ?? "")
        .join(" "),
    );
  const out: T[] = [];
  for (const m of messages) {
    const prev = out.at(-1);
    if (prev && prev.role === m.role && m.role === "user" && textOf(prev) && textOf(prev) === textOf(m)) {
      out[out.length - 1] = m; // keep the newest copy (its id is the live one)
      continue;
    }
    out.push(m);
  }
  return out;
}

/**
 * streamText transform that ends the reply as soon as it starts looping —
 * either repeating itself or echoing the user's prompt back — leaving a
 * readable note instead of an endless wall of repeated text. The opening of
 * each text block is held briefly so an echo is caught before it is shown.
 */
export function createLoopGuardTransform(options: {
  onDetect?: (found: Repetition) => void;
  onEcho?: () => void;
  userText?: string;
} = {}) {
  return ({ stopStream }: { stopStream: () => void }) => {
    const watcher = new RepetitionWatcher();
    const userText = options.userText ?? "";
    const holdChars = Math.min(normaliseForEcho(userText).length, 80);
    const checkEcho = holdChars >= 24;
    let held: StreamPart[] = [];
    let heldText = "";
    let echoChecked = !checkEcho;
    let stopped = false;
    const textOf = (c: StreamPart) =>
      typeof c.text === "string" ? c.text : typeof c.delta === "string" ? c.delta : "";
    const flush = (controller: TransformStreamDefaultController<StreamPart>) => {
      for (const c of held) controller.enqueue(c);
      held = [];
    };
    return new TransformStream<StreamPart, StreamPart>({
      transform(chunk, controller) {
        if (stopped) return;
        if (chunk.type === "text-delta" && !echoChecked) {
          held.push(chunk);
          heldText += textOf(chunk);
          if (normaliseForEcho(heldText).length < holdChars) return;
          echoChecked = true;
          if (detectPromptEcho(heldText, userText)) {
            stopped = true;
            options.onEcho?.();
            controller.enqueue({ ...chunk, text: ECHO_NOTICE, delta: ECHO_NOTICE });
            held = [];
            stopStream();
            return;
          }
          flush(controller);
          watcher.push(heldText);
          return;
        }
        if (held.length && chunk.type !== "text-delta") {
          echoChecked = true;
          flush(controller);
        }
        controller.enqueue(chunk);
        if (chunk.type !== "text-delta") return;
        const delta = textOf(chunk);
        if (!delta) return;
        const found = watcher.push(delta);
        if (!found.looping) return;
        stopped = true;
        options.onDetect?.(found);
        controller.enqueue({ ...chunk, text: LOOP_NOTICE, delta: LOOP_NOTICE });
        stopStream();
      },
      flush(controller) {
        flush(controller);
      },
    });
  };
}

/**
 * Removes looping text from a stopped reply before it is saved, so a loop can
 * never be fed back to the model on later turns.
 */
export function scrubStoppedReply(parts: unknown[]): unknown[] {
  const list = (parts ?? []) as Array<{ type?: string; text?: string }>;
  const stoppedWith = list.find(
    (p) => p?.type === "text" && typeof p.text === "string" && (p.text.includes(LOOP_NOTICE.trim()) || p.text.includes(ECHO_NOTICE)),
  );
  if (!stoppedWith) return parts;
  const notice = stoppedWith.text!.includes(ECHO_NOTICE) ? ECHO_NOTICE : LOOP_NOTICE.replace(/^\s*---\s*/m, "").trim();
  const kept = list.filter((p) => p?.type !== "text");
  return [...kept, { type: "text", text: notice }];
}

type AnyTool = { execute?: (input: unknown, extra: unknown) => Promise<unknown> };

/**
 * Wraps every tool with the repeated-call guard, bounded retries for transient
 * failures, and error interception so an unhandled throw becomes a readable
 * result the model can react to instead of breaking the stream.
 */
export function guardTools<T extends Record<string, unknown>>(
  tools: T,
  guard: ToolCallGuard,
  log?: (message: string) => void,
): T {
  const wrapped: Record<string, unknown> = {};
  for (const [name, definition] of Object.entries(tools)) {
    const t = definition as AnyTool;
    if (typeof t.execute !== "function") {
      wrapped[name] = definition;
      continue;
    }
    const original = t.execute.bind(t);
    wrapped[name] = {
      ...(definition as object),
      execute: async (input: unknown, extra: unknown) => {
        const verdict = guard.check(name, input);
        if (!verdict.allowed) {
          log?.(`[chat] blocked repeated tool call: ${name}`);
          return { error: verdict.reason, blocked: true };
        }
        try {
          return await withRetry(() => original(input, extra), {
            onRetry: (info, attempt) => log?.(`[chat] retrying ${name} (attempt ${attempt}): ${info.message}`),
          });
        } catch (err) {
          const info = classifyError(err);
          log?.(`[chat] tool ${name} failed: ${info.message}`);
          return { error: info.message, retryable: info.retryable };
        }
      },
    };
  }
  return wrapped as T;
}
