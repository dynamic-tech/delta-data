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
  for (let size = 40; size <= 400; size += 20) {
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
export function createLoopGuardTransform(options: {
  onDetect?: (found: Repetition) => void;
} = {}) {
  return ({ stopStream }: { stopStream: () => void }) => {
    const watcher = new RepetitionWatcher();
    return new TransformStream<StreamPart, StreamPart>({
      transform(chunk, controller) {
        controller.enqueue(chunk);
        if (chunk.type !== "text-delta") return;
        const delta = typeof chunk.text === "string" ? chunk.text : typeof chunk.delta === "string" ? chunk.delta : "";
        if (!delta) return;
        const found = watcher.push(delta);
        if (!found.looping) return;
        options.onDetect?.(found);
        controller.enqueue({ ...chunk, text: LOOP_NOTICE, delta: LOOP_NOTICE });
        stopStream();
      },
    });
  };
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
