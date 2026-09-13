import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { acceptInvite } from "@/lib/workspaces.functions";
import { WORKSPACE_COOKIE_NAME, setActiveWorkspaceCookie } from "@/lib/workspace-cookie";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/join")({
  head: () => ({
    meta: [
      { title: "Join a workspace · Delta" },
      { name: "description", content: "Accept your invite and join your data team's shared Delta workspace." },
      { property: "og:title", content: "Join a workspace · Delta" },
      { property: "og:description", content: "Accept your invite to a shared Delta workspace." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  validateSearch: (search: Record<string, unknown>) => ({ token: String(search["token"] ?? "") }),
  component: JoinPage,
});

function JoinPage() {
  const { token } = Route.useSearch();
  const navigate = useNavigate();
  const accept = useServerFn(acceptInvite);
  const [message, setMessage] = useState("Joining the workspace…");

  useEffect(() => {
    if (!token) {
      setMessage("This invite link is missing its code. Ask your teammate to send it again.");
      return;
    }
    accept({ data: { token } })
      .then((res) => {
        setActiveWorkspaceCookie(res.workspaceId);
        toast.success("You've joined the workspace");
        navigate({ to: "/chat" });
      })
      .catch((err: Error) => setMessage(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  return (
    <div className="min-h-screen flex items-center justify-center px-4">
      <Card className="p-8 max-w-md text-sm">
        {message}
        <div className="sr-only">{WORKSPACE_COOKIE_NAME}</div>
      </Card>
    </div>
  );
}
