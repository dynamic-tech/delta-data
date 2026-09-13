import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { listConnections, createConnection, deleteConnection, connectionQuota } from "@/lib/plans.functions";
import { saveCredentials, connectionCredentialStatus, validateConnection } from "@/lib/loads.functions";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";

export const Route = createFileRoute("/_authenticated/connections")({
  component: ConnectionsPage,
});

function ConnectionsPage() {
  const listFn = useServerFn(listConnections);
  const createFn = useServerFn(createConnection);
  const deleteFn = useServerFn(deleteConnection);
  const qc = useQueryClient();
  const { data: conns } = useQuery({ queryKey: ["connections"], queryFn: () => listFn() });
  const credStatusFn = useServerFn(connectionCredentialStatus);
  const { data: credIds } = useQuery({ queryKey: ["credential-status"], queryFn: () => credStatusFn() });
  const quotaFn = useServerFn(connectionQuota);
  const { data: quota } = useQuery({ queryKey: ["connection-quota"], queryFn: () => quotaFn() });
  const [provider, setProvider] = useState<"aws" | "gcp" | "azure">("aws");
  const [scope, setScope] = useState<"workspace" | "user">("workspace");
  const [label, setLabel] = useState("");
  const [region, setRegion] = useState("");
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await createFn({ data: { provider, label, scope, region: region || undefined, credentialHint: hint || undefined } });
      await qc.invalidateQueries({ queryKey: ["connections"] });
      await qc.invalidateQueries({ queryKey: ["connection-quota"] });
      setLabel("");
      setRegion("");
      setHint("");
      toast.success("Connection saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(id: string) {
    await deleteFn({ data: { id } });
    await qc.invalidateQueries({ queryKey: ["connections"] });
    await qc.invalidateQueries({ queryKey: ["connection-quota"] });
  }

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">Cloud connections</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Register the AWS, GCP, and Azure accounts you want Delta to target, then add credentials so Delta can
              actually provision storage and load your data. Credentials are stored server-side only and are never
              returned to the browser.
            </p>
          </div>

          <Card className="p-5">
            <h2 className="text-sm font-semibold">Add connection</h2>
            <p className="text-xs text-muted-foreground mb-3">
              {quota
                ? `Shared with the workspace: ${quota.workspace} of ${quota.limit} · Personal to you: ${quota.user} of ${quota.limit}`
                : "Up to 10 shared and 10 personal cloud accounts."}
            </p>
            <form onSubmit={onCreate} className="grid gap-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Provider</Label>
                  <Select value={provider} onValueChange={(v) => setProvider(v as typeof provider)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="aws">AWS</SelectItem>
                      <SelectItem value="gcp">Google Cloud</SelectItem>
                      <SelectItem value="azure">Azure</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label>Label</Label>
                  <Input value={label} onChange={(e) => setLabel(e.target.value)} required placeholder="prod-analytics" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Region</Label>
                  <Input value={region} onChange={(e) => setRegion(e.target.value)} placeholder="us-east-1" />
                </div>
                <div>
                  <Label>Credential hint</Label>
                  <Input value={hint} onChange={(e) => setHint(e.target.value)} placeholder="secret name / role ARN" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Who can use it</Label>
                  <Select value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
                    <SelectTrigger><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="workspace">Shared with the workspace</SelectItem>
                      <SelectItem value="user">Only me (personal)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <Button type="submit" disabled={busy || !label} className="justify-self-start">
                Save connection
              </Button>
            </form>
          </Card>

          <div className="space-y-2">
            {(conns ?? []).map((c) => (
              <Card key={c.id} className="p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium">{c.label}</div>
                    <div className="text-xs text-muted-foreground font-mono">
                      {c.provider.toUpperCase()}
                      {c.scope === "user" ? " · personal" : " · shared"}
                      {c.region ? ` · ${c.region}` : ""}
                      {(credIds ?? []).includes(c.id) ? " · credentials stored" : " · no credentials"}
                    </div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => onDelete(c.id)}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <CredentialForm connectionId={c.id} provider={c.provider as "aws" | "gcp" | "azure"} />
                  <VerifyButton connectionId={c.id} disabled={!(credIds ?? []).includes(c.id)} />
                </div>
              </Card>
            ))}
            {(conns ?? []).length === 0 && (
              <div className="text-sm text-muted-foreground">No connections yet.</div>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}


const FIELDS: Record<"aws" | "gcp" | "azure", { key: string; label: string; textarea?: boolean; placeholder?: string }[]> = {
  aws: [
    { key: "accessKeyId", label: "Access key ID" },
    { key: "secretAccessKey", label: "Secret access key" },
    { key: "sessionToken", label: "Session token (optional)" },
    { key: "region", label: "Default region", placeholder: "us-east-1" },
    { key: "bucket", label: "Default S3 bucket (optional)" },
  ],
  gcp: [
    { key: "projectId", label: "Project ID" },
    { key: "region", label: "Location", placeholder: "US" },
    { key: "bucket", label: "Default GCS bucket (optional)" },
    { key: "serviceAccountJson", label: "Service account JSON key", textarea: true },
  ],
  azure: [
    { key: "storageAccount", label: "Storage account name" },
    { key: "storageAccountKey", label: "Storage account key" },
    { key: "container", label: "Default container (optional)" },
    { key: "subscriptionId", label: "Subscription ID (for direct deployment)" },
    { key: "resourceGroup", label: "Resource group (for direct deployment)" },
    { key: "tenantId", label: "Directory (tenant) ID" },
    { key: "clientId", label: "App (client) ID" },
    { key: "clientSecret", label: "Client secret" },
  ],
};

function CredentialForm({ connectionId, provider }: { connectionId: string; provider: "aws" | "gcp" | "azure" }) {
  const saveFn = useServerFn(saveCredentials);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  async function onSave() {
    setBusy(true);
    try {
      const payload = Object.fromEntries(Object.entries(values).filter(([, v]) => v.trim() !== ""));
      await saveFn({ data: { connectionId, payload } });
      await qc.invalidateQueries({ queryKey: ["credential-status"] });
      setValues({});
      setOpen(false);
      toast.success("Credentials stored");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to store credentials");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        Add / replace credentials
      </Button>
    );
  }

  return (
    <div className="grid gap-3 border-t border-border/60 pt-3">
      {FIELDS[provider].map((f) => (
        <div key={f.key}>
          <Label>{f.label}</Label>
          {f.textarea ? (
            <Textarea
              rows={5}
              className="font-mono text-xs"
              value={values[f.key] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            />
          ) : (
            <Input
              type={/secret|password|token|key/i.test(f.key) && !/Id$/.test(f.key) ? "password" : "text"}
              placeholder={f.placeholder}
              value={values[f.key] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            />
          )}
        </div>
      ))}
      <div className="flex gap-2">
        <Button size="sm" onClick={onSave} disabled={busy}>
          Save credentials
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function VerifyButton({ connectionId, disabled }: { connectionId: string; disabled: boolean }) {
  const validateFn = useServerFn(validateConnection);
  const [busy, setBusy] = useState(false);
  const [steps, setSteps] = useState<{ step: string; ok: boolean; message: string }[] | null>(null);

  async function onVerify() {
    setBusy(true);
    setSteps(null);
    try {
      const res = await validateFn({ data: { connectionId, target: {} } });
      setSteps(res.steps);
      if (res.ok) toast.success("Credentials verified with a temporary object");
      else toast.error("Verification failed — see the step log");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="w-full">
      <Button size="sm" variant="secondary" onClick={onVerify} disabled={busy || disabled}>
        {busy ? "Verifying…" : "Verify credentials"}
      </Button>
      {steps && (
        <ul className="mt-2 space-y-1 text-xs font-mono">
          {steps.map((s, i) => (
            <li key={i} className={s.ok ? "text-muted-foreground" : "text-destructive"}>
              {s.ok ? "PASS" : "FAIL"} · {s.step} · {s.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
