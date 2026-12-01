import { Button } from "@/components/ui/button";
import type { ReadinessItem, ReadinessStatus } from "@/lib/cloud/readiness.server";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { CheckCircle2, XCircle, ShieldAlert, HelpCircle, Copy } from "lucide-react";
import { Explained } from "@/components/HelpText";

export const readinessStatusStyle: Record<ReadinessStatus, string> = {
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
  if (status === "missing" || status === "sign-in-rejected") return <XCircle className="size-4 text-destructive" />;
  if (status === "no-permission") return <ShieldAlert className="size-4 text-amber-400" />;
  return <HelpCircle className="size-4 text-muted-foreground" />;
}

export function ReadinessItemRow({ item }: { item: ReadinessItem }) {
  return (
    <div className="rounded-md border border-border/60 p-3">
      <div className="flex items-start gap-2">
        <StatusIcon status={item.status} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium"><Explained label={item.title} help={item.why}>{item.title}</Explained></span>
            <span className={cn("rounded border px-1.5 py-0.5 text-[11px]", readinessStatusStyle[item.status])}>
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
