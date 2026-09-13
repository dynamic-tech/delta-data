import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { GithubRepoPanel } from "@/components/GithubRepoPanel";
import { Card } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/_authenticated/profile")({
  head: () => ({
    meta: [
      { title: "Your profile — Delta data platform agent" },
      {
        name: "description",
        content: "Your Delta account, personal GitHub repositories and personal cloud sign-in details.",
      },
      { property: "og:title", content: "Your profile — Delta" },
      { property: "og:description", content: "Manage your personal GitHub repositories and cloud accounts in Delta." },
      { property: "og:type", content: "profile" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: ProfilePage,
});

function ProfilePage() {
  const [email, setEmail] = useState<string | null>(null);

  useEffect(() => {
    supabase.auth.getUser().then(({ data }) => setEmail(data.user?.email ?? null));
  }, []);

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">Your profile</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Repositories and cloud accounts you add here are yours alone — nobody else in the workspace can see or use
              them.
            </p>
          </div>

          <Card className="p-5">
            <div className="text-sm font-semibold">Account</div>
            <div className="text-sm text-muted-foreground mt-1">{email ?? "…"}</div>
            <div className="text-xs text-muted-foreground mt-3">
              Shared repositories and members live on the{" "}
              <Link to="/team" className="text-primary hover:underline">
                team page
              </Link>
              . Cloud sign-in details are on{" "}
              <Link to="/connections" className="text-primary hover:underline">
                cloud connections
              </Link>
              .
            </div>
          </Card>

          <GithubRepoPanel fixedScope="user" title="Your GitHub repositories" />
        </div>
      </div>
    </AppShell>
  );
}
