import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { awsReadiness, listAwsAccounts } from "@/lib/cloud/readiness.functions";
import { ReadinessItemRow, readinessStatusStyle } from "@/components/ReadinessItemRow";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { SectionHelp } from "@/components/HelpText";

export const Route = createFileRoute("/_authenticated/aws-readiness")({
  head: () => ({
    meta: [
      { title: "AWS readiness · Delta" },
      {
        name: "description",
        content:
          "Everything AWS needs before Delta can build your data platform — checked against your own account, item by item.",
      },
      { property: "og:title", content: "AWS readiness · Delta" },
      {
        property: "og:description",
        content: "Check your AWS keys, S3, Glue catalog, Athena and CloudFormation permissions.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AwsReadinessPage,
});

function AwsReadinessPage() {
  const listFn = useServerFn(listAwsAccounts);
  const checkFn = useServerFn(awsReadiness);
  const [connectionId, setConnectionId] = useState("");

  const accounts = useQuery({ queryKey: ["aws-accounts"], queryFn: () => listFn() });
  const check = useMutation({
    mutationFn: (id: string) => checkFn({ data: { connectionId: id } }),
    onError: (err: unknown) => toast.error(err instanceof Error ? err.message : String(err)),
  });

  const list = accounts.data?.accounts ?? [];
  const selected = connectionId || list[0]?.id || "";
  const report = check.data;

  return (
    <AppShell>
      <div className="mx-auto w-full max-w-4xl space-y-4 p-4">
        <div>
          <h1 className="text-xl font-semibold">AWS readiness <SectionHelp title="AWS readiness" /></h1>
          <p className="text-sm text-muted-foreground">
            Delta asks AWS directly whether each prerequisite is in place. Items marked “Delta creates this” are made
            for you during a deployment; the rest need a policy change on the key you saved.
          </p>
        </div>

        <Card className="space-y-3 p-4">
          <Label htmlFor="acct">AWS account</Label>
          {list.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No AWS accounts yet — add one on the Cloud connections page with its access key ID and secret.
            </p>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <select
                id="acct"
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
                value={selected}
                onChange={(e) => setConnectionId(e.target.value)}
              >
                {list.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.label} {a.scope === "user" ? "(personal)" : "(shared)"}
                  </option>
                ))}
              </select>
              <Button onClick={() => selected && check.mutate(selected)} disabled={!selected || check.isPending}>
                {check.isPending ? "Checking AWS…" : "Run check"}
              </Button>
            </div>
          )}
        </Card>

        {report ? (
          <Card className="space-y-3 p-4">
            <div className="flex items-center gap-2">
              <span
                className={cn(
                  "rounded border px-2 py-0.5 text-xs",
                  report.ready ? readinessStatusStyle.present : readinessStatusStyle.missing,
                )}
              >
                {report.ready ? "Ready for Delta to build" : "Something is missing"}
              </span>
              <span className="text-xs text-muted-foreground">
                Checked {new Date(report.checkedAt).toLocaleString()}
              </span>
            </div>
            <div className="space-y-2">
              {report.items.map((i) => (
                <ReadinessItemRow key={i.key} item={i} />
              ))}
            </div>
          </Card>
        ) : null}
      </div>
    </AppShell>
  );
}
