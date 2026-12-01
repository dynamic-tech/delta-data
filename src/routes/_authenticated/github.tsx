import { createFileRoute } from "@tanstack/react-router";
import { useEffect } from "react";
import { AppShell } from "@/components/AppShell";
import { GithubRepoPanel } from "@/components/GithubRepoPanel";
import { Card } from "@/components/ui/card";
import { toast } from "sonner";
import { SectionHelp } from "@/components/HelpText";

export const Route = createFileRoute("/_authenticated/github")({
  head: () => ({
    meta: [
      { title: "GitHub repositories — Delta data platform agent" },
      {
        name: "description",
        content:
          "Connect a GitHub repository to Delta to save and pull Terraform or YAML deployment files both ways, and set up the repository secrets your pipeline needs.",
      },
      { property: "og:title", content: "GitHub repositories — Delta" },
      {
        property: "og:description",
        content: "Two-way GitHub sync for your generated Terraform and YAML deployment pipelines.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: GithubPage,
});

function GithubPage() {
  useEffect(() => {
    const msg = new URLSearchParams(window.location.search).get("github");
    if (msg) {
      if (/^Connected /.test(msg)) toast.success(msg);
      else toast.error(msg);
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">GitHub <SectionHelp title="GitHub" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Keep your generated deployment code in your own repository. Delta commits the Terraform or YAML it
              generates, and reads files back out when you or the agent needs them during a conversation.
            </p>
          </div>

          <GithubRepoPanel />

          <Card className="p-5 space-y-4 text-sm">
            <div>
              <h2 className="text-sm font-semibold">1. Connect with a personal access token</h2>
              <ol className="mt-2 space-y-1.5 text-sm text-muted-foreground list-decimal ml-5">
                <li>
                  On GitHub open <span className="font-mono">Settings → Developer settings → Personal access tokens →
                  Fine-grained tokens</span> and choose <span className="font-mono">Generate new token</span>.
                </li>
                <li>Under Repository access pick the repository you want Delta to write to.</li>
                <li>
                  Under Permissions set <span className="font-mono">Contents: Read and write</span> and{" "}
                  <span className="font-mono">Metadata: Read-only</span>. Add{" "}
                  <span className="font-mono">Workflows: Read and write</span> if you want Delta to commit the GitHub
                  Actions file as well.
                </li>
                <li>Set an expiry, generate the token and copy it — GitHub shows it only once.</li>
                <li>Paste it above with the repository name. It is encrypted before it is stored and never returned to your browser.</li>
              </ol>
              <p className="text-xs text-muted-foreground mt-2">
                A classic token works too — it needs the <span className="font-mono">repo</span> scope (plus{" "}
                <span className="font-mono">workflow</span> for the Actions file). For an organisation repository, an owner
                may have to approve the token first.
              </p>
            </div>

            <div className="border-t border-border/60 pt-4">
              <h2 className="text-sm font-semibold">2. Alternative: connect with GitHub sign-in</h2>
              <p className="text-sm text-muted-foreground mt-1">
                Instead of pasting tokens, your workspace can register one GitHub OAuth app and everyone signs in with a
                consent screen. An owner creates it under{" "}
                <span className="font-mono">Settings → Developer settings → OAuth Apps → New OAuth App</span>, sets the
                callback URL to <span className="font-mono">{typeof window === "undefined" ? "" : window.location.origin}/api/public/github/callback</span>, then
                saves the client ID and client secret with Delta. Once that exists, a “Sign in with GitHub” button appears
                next to the token field.
              </p>
            </div>

            <div className="border-t border-border/60 pt-4">
              <h2 className="text-sm font-semibold">3. Add the repository secrets your pipeline needs</h2>
              <p className="text-sm text-muted-foreground mt-1">
                The YAML option includes a GitHub Actions workflow that deploys on every push to{" "}
                <span className="font-mono">main</span>. In the repository open{" "}
                <span className="font-mono">Settings → Secrets and variables → Actions → New repository secret</span> and
                add the ones for your cloud:
              </p>
              <div className="mt-3 grid gap-3">
                <SecretGroup
                  provider="Amazon Web Services"
                  items={[
                    ["AWS_ACCESS_KEY_ID", "Access key of a user allowed to create S3, Glue, Athena and IAM resources."],
                    ["AWS_SECRET_ACCESS_KEY", "The matching secret access key."],
                  ]}
                />
                <SecretGroup
                  provider="Google Cloud"
                  items={[
                    ["GCP_SERVICE_ACCOUNT_KEY", "The whole service-account JSON key (BigQuery Admin + Storage Admin)."],
                    ["GCP_PROJECT_ID", "The project the tables and bucket are created in."],
                  ]}
                />
                <SecretGroup
                  provider="Azure"
                  items={[
                    [
                      "AZURE_CREDENTIALS",
                      "Output of az ad sp create-for-rbac --sdk-auth for an app registration with Contributor on the resource group.",
                    ],
                  ]}
                />
              </div>
              <p className="text-xs text-muted-foreground mt-3">
                Secrets are write-only on GitHub: nobody, including Delta, can read them back — replace a value by adding
                the secret again. Delta's own copies of your cloud sign-in details stay encrypted on the server and are
                never committed to the repository.
              </p>
            </div>

            <div className="border-t border-border/60 pt-4">
              <h2 className="text-sm font-semibold">4. Save files to GitHub and read them back</h2>
              <ul className="mt-2 space-y-1.5 text-sm text-muted-foreground list-disc ml-5">
                <li>
                  <span className="text-foreground">Save:</span> on any run or pipeline choose Terraform or YAML, then
                  “Save to GitHub”. Files land in your chosen folder; the workflow file goes to{" "}
                  <span className="font-mono">.github/workflows/</span>.
                </li>
                <li>
                  <span className="text-foreground">Pull:</span> “Pull from GitHub” brings the current files back, so
                  edits made by your team in Git are what Delta reads.
                </li>
                <li>
                  <span className="text-foreground">In conversation:</span> pick a repository above the message box, then
                  mention a path — “look at <span className="font-mono">delta/orders/terraform/main.tf</span>” — or just
                  describe the file and Delta will find it in the repository.
                </li>
              </ul>
            </div>
          </Card>
        </div>
      </div>
    </AppShell>
  );
}

function SecretGroup({ provider, items }: { provider: string; items: Array<[string, string]> }) {
  return (
    <div className="rounded-md border border-border/60 p-3">
      <div className="text-xs font-medium">{provider}</div>
      <ul className="mt-1.5 space-y-1">
        {items.map(([name, help]) => (
          <li key={name} className="text-xs text-muted-foreground">
            <span className="font-mono text-foreground">{name}</span> — {help}
          </li>
        ))}
      </ul>
    </div>
  );
}
