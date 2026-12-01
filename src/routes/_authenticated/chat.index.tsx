import { createFileRoute, redirect } from "@tanstack/react-router";
import { listThreads, createThread } from "@/lib/threads.functions";

export const Route = createFileRoute("/_authenticated/chat/")({
  head: () => ({ meta: [
    { title: "Open a conversation · Delta" },
    { name: "description", content: "Continue a saved conversation with Delta or start a new data engineering discussion." },
    { property: "og:title", content: "Open a conversation · Delta" },
    { property: "og:description", content: "Continue a saved conversation or start a new data engineering discussion." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
  loader: async () => {
    const threads = await listThreads();
    if (threads.length > 0) throw redirect({ to: "/chat/$threadId", params: { threadId: threads[0].id } });
    const t = await createThread({ data: { title: "New conversation" } });
    throw redirect({ to: "/chat/$threadId", params: { threadId: t.id } });
  },
  component: () => null,
});
