import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useMutation } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { azureReadiness, listAzureAccounts } from "@/lib/cloud/readiness.functions";
import type { ReadinessItem, ReadinessStatus } from "@/lib/cloud/readiness.server";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { CheckCircle2, XCircle, ShieldAlert, HelpCircle, Copy } from "lucide-react";
import { Explained, SectionHelp } from "@/components/HelpText";

export const Route = createFileRoute("/_authenticated/azure-readiness")({
  head: () => ({
    meta: [
      { title: "Azure readiness · Delta" },
      {
        name: "description",
        content:
          "Everything Azure needs before Delta can build your data platform — checked against your own subscription, item by item.",
      },
      { property: "og:title", content: "Azure readiness · Delta" },
      {
        property: "og:description",
        content: "Check your Azure subscription, app registration, providers, storage, vault and Synapse workspace.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: AzureReadinessPage,
});

const statusStyle: Record<ReadinessStatus, string> = {
  present: "text-emerald-400 border-emerald-400/40",
  missing: "text-destructive border-destructive/40",
  "no-permission": "text-amber-400 border-amber-400/40",
  "sign-in-rejected": "text-destructive border-destructive/40",
  unknown: "text-muted-foreground border-border",
};

const statusLabel: Record<ReadinessStatus, string> = {
  present: "Present",
  missing: "Missing",
  "no-permission": "No permission",
  "sign-in-rejected": "Sign-in rejected",
  unknown: "Unclear",
};

function StatusIcon({ status }: { status: ReadinessStatus }) {
  if (status === "present") return <CheckCircle2 className="size-4 text-emerald-400" />;
  if (status === "missing") return <XCircle className="size-4 text-destructive" />;
  if (status === "no-permission") return <ShieldAlert className="size-4 text-amber-400" />;
  return <HelpCircle className="size-4 text-muted-foreground" />;
}

function ItemRow({ item }: { item: ReadinessItem }) {
  return (
    <div className="rounded-md border border-border/60 p-3">
      <div className="flex items-start gap-2">
        <StatusIcon status={item.status} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium"><Explained label={item.title} help={item.why}>{item.title}</Explained></span>
            <span className={cn("rounded border px-1.5 py-0.5 text-[11px]", statusStyle[item.status])}>
              {statusLabel[item.status]}
            </span>
            {item.canAutoCreate && item.status !== "present" ? (
              <span className="rounded border border-primary/40 px-1.5 py-0.5 text-[11px] text-primary">
                Delta creates this
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-sm text-muted-foreground">{item.why}</p>
          <p className="mt-1 text-sm">{item.detail}</p>
          {item.fix && item.status !== "present" ? (
            <div className="mt-2 flex items-start gap-2">
              <pre className="flex-1 overflow-x-auto rounded bg-muted p-2 text-xs font-mono">{item.fix}</pre>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Copy suggested command for ${item.title}`}
                onClick={() => {
                  navigator.clipboard.writeText(item.fix!);
                  toast.success("Command copied");
                }}
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function AzureReadinessPage() {
  const listFn = useServerFn(listAzureAccounts);
  const checkFn = useServerFn(azureReadiness);
  const [connectionId, setConnectionId] = useState("");

  const accounts = useQuery({ queryKey: ["azure-accounts"], queryFn: () => listFn() });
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
          <h1 className="text-xl font-semibold">Azure readiness <SectionHelp title="Azure readiness" /></h1>
          <p className="text-sm text-muted-foreground">
            Delta asks Azure directly whether each prerequisite exists. Items marked “Delta creates this” are made for
            you during a deployment; the rest you (or your Azure admin) must put in place first.
          </p>
        </div>

        <Card className="space-y-3 p-4">
          <Label htmlFor="acct">Azure account</Label>
          {list.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No Azure accounts yet — add one on the Cloud connections page, with its app registration details.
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
                {check.isPending ? "Checking Azure…" : "Run check"}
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
                  report.ready ? statusStyle.present : statusStyle.missing,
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
                <ItemRow key={i.key} item={i} />
              ))}
            </div>
          </Card>
        ) : null}
      </div>
    </AppShell>
  );
}
