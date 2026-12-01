import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Markdown } from "@/components/Markdown";
import { toast } from "sonner";
import { Paperclip, Send, Loader2, Wrench, ChevronDown, ChevronRight, Copy, Printer, Sparkles, GitBranch, Brain } from "lucide-react";
import { Link } from "@tanstack/react-router";
import { profileText, proposeCleaning } from "@/lib/profiling";
import { readableValue } from "@/lib/ui-guidance";

export function ChatWindow({
  threadId,
  initialMessages,
  initialHasMore = false,
  initialOldestSeq = null,
  onDatasetUploaded,
}: {
  threadId: string;
  initialMessages: UIMessage[];
  initialHasMore?: boolean;
  initialOldestSeq?: number | null;
  onDatasetUploaded?: () => void;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [uploading, setUploading] = useState(false);
  const [hasEarlier, setHasEarlier] = useState(initialHasMore);
  const [oldestSeq, setOldestSeq] = useState<number | null>(initialOldestSeq);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const skipScrollRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Whether the view is pinned to the bottom (user hasn't scrolled up to read history).
  const stickToBottomRef = useRef(true);
  // Force an instant jump to the bottom on the next render (transcript replacement, send).
  const forceBottomRef = useRef(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);


  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => setToken(data.session?.access_token ?? null));
  }, []);

  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: "/api/chat",
        headers: async (): Promise<Record<string, string>> => {
          const { data } = await supabase.auth.getSession();
          const access = data.session?.access_token;
          return access ? { Authorization: `Bearer ${access}` } : {};
        },
        // Send only the new message; the server rebuilds the stored history.
        prepareSendMessagesRequest: ({ messages, id, trigger, messageId }) => ({
          body: { threadId, id, trigger, messageId, message: messages.at(-1) },
        }),
      }),
    [threadId],
  );

  const { messages, sendMessage: rawSend, status, error, setMessages, regenerate, stop } = useChat({
    id: threadId,
    messages: initialMessages,
    transport,
    onError: (e) => toast.error(e.message),
  });

  const isLoading = status === "submitted" || status === "streaming";

  // One send at a time, and an identical message within a few seconds is a
  // double-submit, not a new question.
  const inFlightRef = useRef(false);
  const lastSentRef = useRef<{ text: string; at: number }>({ text: "", at: 0 });
  async function sendMessage(msg: { text: string }) {
    const norm = msg.text.trim().replace(/\s+/g, " ");
    if (!norm || inFlightRef.current) return;
    if (lastSentRef.current.text === norm && Date.now() - lastSentRef.current.at < 5_000) return;
    inFlightRef.current = true;
    lastSentRef.current = { text: norm, at: Date.now() };
    try {
      await rawSend({ text: msg.text });
    } finally {
      inFlightRef.current = false;
    }
  }

  // Watchdog: if nothing arrives for a long while, unlock the box and offer a retry.
  const [stalled, setStalled] = useState(false);
  const progressSig = `${status}:${messages.length}:${JSON.stringify(messages.at(-1)?.parts ?? []).length}`;
  useEffect(() => {
    setStalled(false);
    if (!isLoading) return;
    const t = setTimeout(() => setStalled(true), 120_000);
    return () => clearTimeout(t);
  }, [progressSig, isLoading]);
  async function retryStalled() {
    setStalled(false);
    await stop();
    inFlightRef.current = false;
    await regenerate();
  }

  // When the route re-reads the thread (e.g. switching back to this tab), adopt the
  // fresh transcript instead of keeping whatever was rendered from the stale cache.
  const appliedRef = useRef<string>("");
  useEffect(() => {
    if (isLoading) return;
    const signature = `${initialMessages.length}:${initialMessages.at(-1)?.id ?? ""}`;
    if (appliedRef.current === signature) return;
    appliedRef.current = signature;
    const currentLast = messages.at(-1)?.id ?? "";
    const incomingLast = initialMessages.at(-1)?.id ?? "";
    // Never drop locally loaded earlier pages or an in-flight reply.
    if (incomingLast === currentLast && messages.length >= initialMessages.length) return;
    setMessages(initialMessages);
    setHasEarlier(initialHasMore);
    setOldestSeq(initialOldestSeq);
    // Replacing the transcript must land at the newest message, never mid-history.
    forceBottomRef.current = true;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialMessages, initialHasMore, initialOldestSeq, isLoading]);

  useEffect(() => {
    if (skipScrollRef.current) {
      skipScrollRef.current = false;
      return;
    }
    const el = scrollRef.current;
    if (!el) return;
    if (forceBottomRef.current) {
      forceBottomRef.current = false;
      stickToBottomRef.current = true;
      el.scrollTop = el.scrollHeight;
      return;
    }
    // Only follow the stream while the user is already at the bottom; if they
    // scrolled up to read history, leave the view where it is.
    if (!stickToBottomRef.current) return;
    el.scrollTo({ top: el.scrollHeight, behavior: status === "streaming" ? "auto" : "smooth" });
  }, [messages, status]);

  async function loadEarlier() {
    if (!hasEarlier || oldestSeq == null || loadingEarlier) return;
    setLoadingEarlier(true);
    const el = scrollRef.current;
    const previousHeight = el?.scrollHeight ?? 0;
    try {
      const { loadThreadMessages } = await import("@/lib/threads.functions");
      const page = await loadThreadMessages({ data: { threadId, before: oldestSeq } });
      skipScrollRef.current = true;
      setMessages((prev) => [...(page.messages as unknown as UIMessage[]), ...prev]);
      setHasEarlier(page.hasMore);
      setOldestSeq(page.oldestSeq);
      requestAnimationFrame(() => {
        if (el) el.scrollTop = el.scrollHeight - previousHeight;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not load earlier messages");
    } finally {
      setLoadingEarlier(false);
    }
  }

  useEffect(() => {
    if (!isLoading) inputRef.current?.focus();
  }, [isLoading, threadId]);

  async function onSend() {
    const text = input.trim();
    if (!text || isLoading || !token) return;
    setInput("");
    // Sending always pins the view to the bottom for the streaming reply.
    stickToBottomRef.current = true;
    forceBottomRef.current = true;
    await sendMessage({ text });
  }

  async function onUpload(file: File) {
    if (!token) return;
    setUploading(true);
    try {
      const { data: userData } = await supabase.auth.getUser();
      if (!userData.user) throw new Error("Not signed in");
      const path = `${userData.user.id}/${threadId}/${Date.now()}-${file.name}`;
      const { error: upErr } = await supabase.storage.from("datasets").upload(path, file, {
        upsert: false,
        contentType: file.type || "application/octet-stream",
      });
      if (upErr) throw upErr;

      // Client-side lightweight CSV profile (up to first 5MB, or JSON structure)
      const { sampleRows, rowCount, columnCount, columnStats, qualityIssues, cleaningProposals } =
        await profileFile(file);

      const { createDataset } = await import("@/lib/datasets.functions");
      const { saveProfile } = await import("@/lib/datasets.functions");
      const ds = await createDataset({
        data: {
          threadId,
          name: file.name,
          sourceType: "upload",
          storagePath: path,
          sizeBytes: file.size,
          rowCount,
          columnCount,
          sampleRows,
        },
      });
      await saveProfile({
        data: {
          datasetId: ds.id,
          columnStats,
          qualityIssues,
          cleaningProposals,
        },
      });
      onDatasetUploaded?.();
      await sendMessage({
        text: `I uploaded a dataset. datasetId=${ds.id}. Please call profileDataset with that id, then walk me through the quality findings and start asking the discovery questions.`,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="flex flex-col h-full">
      <div
        ref={scrollRef}
        className="flex-1 overflow-y-auto overflow-x-hidden px-4 md:px-8 py-6"
        onScroll={() => {
          const el = scrollRef.current;
          if (!el) return;
          stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
        }}
      >
        <div className="max-w-3xl mx-auto space-y-6">
          {hasEarlier && (
            <div className="flex justify-center">
              <Button variant="outline" size="sm" onClick={loadEarlier} disabled={loadingEarlier}>
                {loadingEarlier ? (
                  <>
                    <Loader2 className="size-3.5 animate-spin" /> Loading earlier messages…
                  </>
                ) : (
                  "Load earlier messages"
                )}
              </Button>
            </div>
          )}
          {messages.length === 0 && <EmptyState />}
          {messages.map((m) => (
            <MessageBubble key={m.id} message={m} />
          ))}
          {isLoading && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="size-3.5 animate-spin" /> Delta is thinking…
            </div>
          )}
          {isLoading && stalled && (
            <div className="flex items-center gap-3 text-sm text-amber-400">
              Delta didn't respond.
              <Button size="sm" variant="outline" onClick={retryStalled}>
                Retry
              </Button>
            </div>
          )}
          {error && <div className="text-sm text-destructive">{error.message}</div>}
        </div>
      </div>
      <ThreadRepoPicker threadId={threadId} />
      <SuggestedPrompts
        threadId={threadId}
        messageCount={messages.length}
        busy={isLoading}
        onPick={(text) => {
          if (isLoading || !token) return;
          sendMessage({ text });
        }}
      />
      {messages.length > 0 && (
        <div className="border-t border-border/40 px-4 md:px-8 py-1.5">
          <div className="max-w-3xl mx-auto flex items-center justify-end gap-1">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-muted-foreground"
              aria-label="Copy conversation"
              title="Copy conversation"
              onClick={() => copyConversation(messages)}
            >
              <Copy className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 text-xs text-muted-foreground"
              aria-label="Print"
              title="Print"
              onClick={() => printConversation(messages)}
            >
              <Printer className="size-3.5" />
            </Button>
          </div>
        </div>
      )}

      <div className="border-t border-border/60 bg-card/50 backdrop-blur px-4 md:px-8 py-3">
        <div className="max-w-3xl mx-auto">
          <div className="flex items-end gap-2">
            <label className="cursor-pointer inline-flex items-center justify-center h-9 w-9 rounded-md border border-border hover:bg-accent">
              <input
                type="file"
                className="hidden"
                accept=".csv,.json,.tsv,.parquet,.txt"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onUpload(f);
                  e.target.value = "";
                }}
                disabled={uploading || isLoading}
              />
              {uploading ? <Loader2 className="size-4 animate-spin" /> : <Paperclip className="size-4" />}
            </label>
            <Textarea
              ref={inputRef}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  onSend();
                }
              }}
              placeholder="Describe your dataset, ask about architectures, or upload a file…"
              rows={2}
              className="resize-none min-h-[44px] max-h-40"
              disabled={isLoading}
            />
            <Button onClick={onSend} disabled={!input.trim() || isLoading} size="icon">
              <Send className="size-4" />
            </Button>
          </div>
          <div className="mt-1 text-[11px] text-muted-foreground">
            Cost estimates are directional. Delta will always ask before applying destructive transformations.
          </div>
        </div>
      </div>
    </div>
  );
}

function EmptyState() {
  return (
    <Card className="p-6 bg-card/40 border-dashed">
      <h2 className="text-lg font-semibold mb-1">Start a conversation with Delta</h2>
      <p className="text-sm text-muted-foreground mb-3">
        Upload a CSV or describe your data. Delta will profile, ask sharp discovery questions, then propose star / snowflake /
        medallion / lakehouse architectures across AWS, GCP, and Azure with directional cost estimates.
      </p>
      <ul className="text-sm text-muted-foreground list-disc ml-5 space-y-1">
        <li>"I have 40 GB of transactional CSV I need to serve to a BI dashboard."</li>
        <li>"Design a medallion lakehouse on Azure for streaming clickstream data."</li>
        <li>"Compare BigQuery vs Redshift vs Synapse for 2 TB with 30 concurrent analysts."</li>
      </ul>
    </Card>
  );
}

function MessageBubble({ message }: { message: UIMessage }) {
  const isUser = message.role === "user";
  return (
    <div className={isUser ? "flex justify-end" : "flex justify-start"}>
      <div
        className={
            isUser
              ? "max-w-[85%] min-w-0 rounded-2xl rounded-br-sm bg-primary text-primary-foreground px-4 py-2.5 text-sm break-words"
              : "max-w-[92%] min-w-0 rounded-2xl rounded-bl-sm bg-card border border-border/60 px-4 py-3 text-sm"
        }
      >
        <div className={isUser ? undefined : "space-y-3"}>
          {message.parts.map((part, i) => {
            if (part.type === "text") {
              const text = (part as { text?: string }).text ?? "";
              if (!text.trim()) return null;
              return isUser ? (
                <div key={i} className="whitespace-pre-wrap break-words">{text}</div>
              ) : (
                <div key={i} className="min-w-0 break-words">
                  <Markdown>{text}</Markdown>
                </div>
              );
            }
            if (part.type === "reasoning") {
              return <ThinkingBlock key={i} text={(part as { text?: string }).text ?? ""} />;
            }
            if (part.type?.startsWith("tool-")) {
              return <ToolCard key={i} part={part as ToolPart} />;
            }
            return null;
          })}
        </div>
      </div>
    </div>
  );
}

/**
 * Delta's reasoning, rendered as a collapsible, muted block with proper
 * markdown formatting and breathing room — never jammed against the answer.
 */
function ThinkingBlock({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  if (!text.trim()) return null;
  return (
    <div className="rounded-lg border border-border/50 bg-muted/30 text-xs">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left text-muted-foreground"
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        <Brain className="size-3 text-primary" />
        <span className="font-medium">Delta's thinking</span>
        <span className="text-muted-foreground/70">· {open ? "hide" : "show"}</span>
      </button>
      {open && (
        <div className="border-t border-border/50 px-3 py-3 text-muted-foreground leading-relaxed [&_p]:my-2 [&_li]:my-0.5">
          <Markdown>{text}</Markdown>
        </div>
      )}
    </div>
  );
}

type ToolPart = {
  type: string;
  toolCallId?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
};

function ToolCard({ part }: { part: ToolPart }) {
  const [open, setOpen] = useState(false);
  const name = part.type.replace(/^tool-/, "");
  const done = part.state === "output-available" || part.state === "result";
  const planIdMaybe =
    (part.output as { planId?: string } | undefined)?.planId ??
    (part.output as { artifactId?: string } | undefined)?.artifactId;
  return (
    <div className="my-2 rounded-lg border border-border/60 bg-muted/40 text-xs">
      <button
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 px-3 py-2 text-left"
      >
        {open ? <ChevronDown className="size-3" /> : <ChevronRight className="size-3" />}
        <Wrench className="size-3 text-primary" />
        <span className="font-medium" title={name}>{readableValue(name)}</span>
        <span className="text-muted-foreground">
          {done ? "· Finished" : part.state === "output-error" ? "· Could not complete" : "· Working"}
        </span>
        {name === "recommendArchitecture" && (part.output as { planId?: string })?.planId && (
          <Link
            to="/plans/$planId"
            params={{ planId: (part.output as { planId: string }).planId }}
            className="ml-auto text-primary hover:underline"
            onClick={(e) => e.stopPropagation()}
          >
            open plan →
          </Link>
        )}
        {name !== "recommendArchitecture" && planIdMaybe && (
          <span className="ml-auto text-muted-foreground">id: {planIdMaybe.slice(0, 8)}</span>
        )}
      </button>
      {open && (
        <div className="border-t border-border/60 p-3 space-y-2">
          {part.input !== undefined && (
            <div>
              <div className="text-muted-foreground mb-1">Request details (JSON)</div>
              <pre className="overflow-x-auto text-[11px]">{JSON.stringify(part.input, null, 2)}</pre>
            </div>
          )}
          {part.output !== undefined && (
            <div>
              <div className="text-muted-foreground mb-1">Result details (JSON)</div>
              <pre className="overflow-x-auto text-[11px]">{JSON.stringify(part.output, null, 2)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

async function profileFile(file: File) {
  const MAX = 5 * 1024 * 1024;
  const slice = file.size > MAX ? file.slice(0, MAX) : file;
  const text = await slice.text();
  const profile = profileText(file.name, text, { totalBytes: file.size, readBytes: slice.size });
  return { ...profile, cleaningProposals: proposeCleaning(profile) };
}

function messageText(m: UIMessage): string {
  return m.parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("\n");
}

function buildTranscript(messages: UIMessage[]): string {
  return messages
    .map((m) => `${m.role === "user" ? "You" : "Delta"}:\n${messageText(m)}`)
    .join("\n\n---\n\n");
}

async function copyConversation(messages: UIMessage[]) {
  try {
    await navigator.clipboard.writeText(buildTranscript(messages));
    toast.success("Conversation copied to clipboard");
  } catch {
    toast.error("Copy failed — your browser blocked clipboard access");
  }
}

function printConversation(messages: UIMessage[]) {
  const escape = (s: string) =>
    s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const body = messages
    .map(
      (m) => `
      <div class="msg ${m.role}">
        <div class="who">${m.role === "user" ? "You" : "Delta"}</div>
        <div class="text">${escape(messageText(m)).replace(/\n/g, "<br/>")}</div>
      </div>`,
    )
    .join("");
  const win = window.open("", "_blank", "width=800,height=900");
  if (!win) {
    toast.error("Print failed — allow pop-ups for this site");
    return;
  }
  win.document.write(`<!doctype html><html><head><title>Delta conversation</title>
    <style>
      body { font-family: system-ui, sans-serif; margin: 40px; color: #111; }
      h1 { font-size: 18px; }
      .msg { margin: 0 0 18px; padding: 10px 14px; border: 1px solid #ddd; border-radius: 10px; }
      .msg.user { background: #f3f6ff; }
      .who { font-size: 11px; text-transform: uppercase; letter-spacing: .05em; color: #666; margin-bottom: 4px; }
      .text { font-size: 13px; line-height: 1.5; white-space: pre-wrap; }
      .meta { font-size: 11px; color: #888; margin-bottom: 20px; }
    </style></head><body>
    <h1>Delta conversation transcript</h1>
    <div class="meta">Exported ${new Date().toLocaleString()}</div>
    ${body}
    <script>window.onload = () => { window.print(); };</script>
    </body></html>`);
  win.document.close();
}

function SuggestedPrompts({
  threadId,
  messageCount,
  busy,
  onPick,
}: {
  threadId: string;
  messageCount: number;
  busy: boolean;
  onPick: (text: string) => void;
}) {
  const [items, setItems] = useState<string[]>([]);
  const [loadingSuggestions, setLoadingSuggestions] = useState(false);

  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    setLoadingSuggestions(true);
    (async () => {
      try {
        const { suggestPrompts } = await import("@/lib/suggestions.functions");
        const res = await suggestPrompts({ data: { threadId } });
        if (!cancelled) setItems(res.suggestions ?? []);
      } catch {
        if (!cancelled) setItems([]);
      } finally {
        if (!cancelled) setLoadingSuggestions(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [threadId, messageCount, busy]);

  if (busy) return null;
  if (!items.length)
    return loadingSuggestions ? (
      <div className="border-t border-border/40 px-4 md:px-8 py-2">
        <div className="max-w-3xl mx-auto flex items-center gap-2 text-[11px] text-muted-foreground">
          <Sparkles className="size-3" /> Thinking of good next questions…
        </div>
      </div>
    ) : null;

  return (
    <div className="border-t border-border/40 px-4 md:px-8 py-2">
      {/* One centered line: suggestions scroll left-to-right across the full
          conversation width. */}
      <div className="flex items-center justify-center gap-1.5">
        <div className="flex min-w-0 flex-nowrap items-center justify-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {items.map((s) => (
            <button
              key={s}
              onClick={() => onPick(s)}
              className="shrink-0 whitespace-nowrap text-left text-xs rounded-full border border-border/70 bg-card/60 px-3 py-1.5 hover:bg-accent hover:text-accent-foreground transition-colors"
            >
              {s}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Picks the GitHub repository this conversation refers to. */
function ThreadRepoPicker({ threadId }: { threadId: string }) {
  const [repos, setRepos] = useState<Array<{ id: string; repo: string; scope: string; hasToken: boolean }>>([]);
  const [selected, setSelected] = useState<string>("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [{ listGithubRepos, getThreadRepo }] = await Promise.all([import("@/lib/github.functions")]);
        const [list, current] = await Promise.all([listGithubRepos(), getThreadRepo({ data: { threadId } })]);
        if (!alive) return;
        setRepos(list.repos.filter((r) => r.hasToken).map((r) => ({ id: r.id, repo: r.repo, scope: r.scope, hasToken: r.hasToken })));
        setSelected(current.connectionId ?? "");
      } catch {
        /* repositories are optional */
      }
    })();
    return () => {
      alive = false;
    };
  }, [threadId]);

  if (repos.length === 0) return null;

  async function pick(value: string) {
    setSelected(value);
    setSaving(true);
    try {
      const { setThreadRepo } = await import("@/lib/github.functions");
      await setThreadRepo({ data: { threadId, connectionId: value === "" ? null : value } });
      toast.success(value === "" ? "Repository unlinked from this conversation" : "Delta will use that repository here");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not set the repository");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="border-t border-border/40 px-4 md:px-8 py-1.5">
      <div className="max-w-3xl mx-auto flex items-center gap-2 text-xs text-muted-foreground">
        <GitBranch className="size-3.5" />
        <span>Repository</span>
        <select
          className="h-7 rounded-md border border-border/60 bg-background px-2 text-xs"
          value={selected}
          onChange={(e) => pick(e.target.value)}
          disabled={saving}
          aria-label="Repository for this conversation"
        >
          <option value="">None</option>
          {repos.map((r) => (
            <option key={r.id} value={r.id}>
              {r.repo} ({r.scope === "workspace" ? "shared" : "personal"})
            </option>
          ))}
        </select>
        {selected && <span className="hidden sm:inline">Mention a path and Delta will read it.</span>}
      </div>
    </div>
  );
}
