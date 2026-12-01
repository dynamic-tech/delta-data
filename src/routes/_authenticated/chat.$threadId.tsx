import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { ChatWindow } from "@/components/ChatWindow";
import { loadThreadMessages } from "@/lib/threads.functions";
import type { UIMessage } from "ai";

export const Route = createFileRoute("/_authenticated/chat/$threadId")({
  head: () => ({ meta: [
    { title: "Conversation · Delta" },
    { name: "description", content: "Your saved Delta conversation about datasets, cloud architecture, and data pipelines." },
    { property: "og:title", content: "Conversation · Delta" },
    { property: "og:description", content: "A saved conversation about datasets, cloud architecture, and data pipelines." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  component: ChatThreadPage,
});

function ChatThreadPage() {
  const { threadId } = Route.useParams();
  const loadFn = useServerFn(loadThreadMessages);

  const { data, isLoading } = useQuery({
    queryKey: ["messages", threadId],
    queryFn: () => loadFn({ data: { threadId } }),
    // Always re-read the thread when it is opened again so replies written after
    // the last visit are never served from a stale cache.
    staleTime: 0,
    refetchOnMount: "always",
  });

  return (
    <AppShell activeThreadId={threadId}>
      {isLoading ? (
        <div className="flex-1 flex items-center justify-center text-sm text-muted-foreground">
          Loading conversation…
        </div>
      ) : (
        <ChatWindow
          key={threadId}
          threadId={threadId}
          initialMessages={(data?.messages ?? []) as UIMessage[]}
          initialHasMore={data?.hasMore ?? false}
          initialOldestSeq={data?.oldestSeq ?? null}
        />
      )}
    </AppShell>
  );
}
