import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { listConnections, createConnection, deleteConnection, connectionQuota } from "@/lib/plans.functions";
import {
  saveCredentials,
  connectionCredentialStatus,
  connectionCredentialSummary,
  validateConnection,
  type CredentialSummaryField,
} from "@/lib/loads.functions";
import { Textarea } from "@/components/ui/textarea";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import {
  CREDENTIAL_SPECS,
  assessCredentials,
  type CredentialAssessment,
} from "@/lib/cloud/credential-spec";

export const Route = createFileRoute("/_authenticated/connections")({
  head: () => ({ meta: [
    { title: "Cloud connections · Delta" },
    { name: "description", content: "Manage cloud accounts, credentials, and connection checks for Delta pipelines." },
    { property: "og:title", content: "Cloud connections · Delta" },
    { property: "og:description", content: "Manage cloud accounts, credentials, and connection checks for Delta pipelines." },
    { property: "og:type", content: "website" },
    { name: "twitter:card", content: "summary" },
  ] }),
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
  const credSummaryFn = useServerFn(connectionCredentialSummary);
  const { data: credSummary } = useQuery({
    queryKey: ["credential-summary"],
    queryFn: () => credSummaryFn(),
  });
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
            <h1 className="text-2xl font-semibold">Cloud connections <SectionHelp title="Cloud connections" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Save a cloud account, then add its sign-in details to load data or deploy pipelines. Secret values stay encrypted and are not displayed again.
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
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="connection-provider">Provider</Label>
                  <Select value={provider} onValueChange={(v) => setProvider(v as typeof provider)}>
                    <SelectTrigger id="connection-provider"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="aws">AWS</SelectItem>
                      <SelectItem value="gcp">Google Cloud</SelectItem>
                      <SelectItem value="azure">Azure</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="connection-name">Label</Label>
                  <Input id="connection-name" value={label} onChange={(e) => setLabel(e.target.value)} required placeholder="Production analytics" />
                  <p className="text-xs text-muted-foreground mt-1">Required · a recognizable name for this account.</p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="connection-region">Region</Label>
                  <Input id="connection-region" value={region} onChange={(e) => setRegion(e.target.value)} placeholder={provider === "aws" ? "us-east-1" : provider === "gcp" ? "europe-west4" : "eastus"} />
                </div>
                <div>
                  <Label htmlFor="connection-reference">Credential hint</Label>
                  <Input id="connection-reference" value={hint} onChange={(e) => setHint(e.target.value)} placeholder="Analytics access key — no secrets" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label htmlFor="connection-access">Who can use it</Label>
                  <Select value={scope} onValueChange={(v) => setScope(v as typeof scope)}>
                    <SelectTrigger id="connection-access"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="workspace">Shared with the workspace</SelectItem>
                      <SelectItem value="user">Only me (personal)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="rounded-md border border-border/60 bg-muted/20 p-3">
                <div className="text-xs font-medium">{CREDENTIAL_SPECS[provider].name} needs</div>
                <p className="text-xs text-muted-foreground mt-1">{CREDENTIAL_SPECS[provider].summary}</p>
                <ul className="mt-2 space-y-1">
                  {CREDENTIAL_SPECS[provider].groups
                    .filter((g) => g.requiredForCapability && g.fields.length > 0)
                    .map((g) => (
                      <li key={g.id} className="text-xs text-muted-foreground">
                        <span className="font-mono text-foreground">{g.title}</span>{" "}
                        <span className="font-mono">
                          ({g.capability === "load" ? "for loads" : "for deployment"})
                        </span>
                        : {g.fields.filter((f) => f.required).map((f) => f.label).join(", ")}
                      </li>
                    ))}
                </ul>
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
                    {c.provider === "azure" && c.tenant_id && (
                      <div className="text-xs text-muted-foreground mt-0.5">
                        Pinned to directory <span className="font-mono">{c.tenant_id}</span>
                        {c.subscription_id ? (
                          <>
                            {" "}
                            · subscription <span className="font-mono">{c.subscription_id}</span>
                          </>
                        ) : null}
                      </div>
                    )}
                  </div>
                  <Button size="sm" variant="ghost" aria-label={`Delete ${c.label}`} title={`Delete ${c.label}`} onClick={() => onDelete(c.id)}>
                    <Trash2 className="size-4" />
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <CredentialForm
                    connectionId={c.id}
                    provider={c.provider as "aws" | "gcp" | "azure"}
                    saved={credSummary?.[c.id] ?? []}
                    pinnedTenantId={(c as { tenant_id?: string | null }).tenant_id ?? null}
                    pinnedSubscriptionId={(c as { subscription_id?: string | null }).subscription_id ?? null}
                  />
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


function CapabilityChips({ assessment }: { assessment: CredentialAssessment }) {
  const label: Record<"load" | "deploy", string> = {
    load: "Load data",
    deploy: "Create cloud resources",
  };
  return (
    <div className="flex flex-wrap gap-2">
      {assessment.capabilities.map((c) => (
        <span
          key={c.capability}
          className={`rounded border px-2 py-0.5 text-[11px] font-mono ${
            c.ready
              ? "border-primary/40 text-primary"
              : "border-border text-muted-foreground"
          }`}
          title={c.ready ? "All required values present" : `Still needed: ${c.missing.map((m) => m.label).join(", ")}`}
        >
          {c.ready ? "Values provided" : "Values missing"} · {label[c.capability]}
        </span>
      ))}
    </div>
  );
}

function CredentialForm({
  connectionId,
  provider,
  saved,
  pinnedTenantId = null,
  pinnedSubscriptionId = null,
}: {
  connectionId: string;
  provider: "aws" | "gcp" | "azure";
  saved: CredentialSummaryField[];
  pinnedTenantId?: string | null;
  pinnedSubscriptionId?: string | null;
}) {
  const [confirmTenantChange, setConfirmTenantChange] = useState(false);
  const saveFn = useServerFn(saveCredentials);
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const spec = CREDENTIAL_SPECS[provider];

  const savedByKey = new Map(saved.map((s) => [s.key, s]));
  // Prefill ordinary fields with what is stored; secrets stay blank but count as present.
  const prefilled: Record<string, string> = {};
  for (const s of saved) if (!s.secret && s.value) prefilled[s.key] = s.value;
  const effective: Record<string, string> = { ...prefilled, ...values };
  // Secrets already stored satisfy their requirement even though they are not shown.
  const forAssessment: Record<string, string> = { ...effective };
  for (const s of saved) if (s.secret && !forAssessment[s.key]) forAssessment[s.key] = "stored";

  const raw = assessCredentials(provider, forAssessment);
  // Never warn about the shape of a stored secret the member has not retyped.
  const assessment = {
    ...raw,
    warnings: raw.warnings.filter((w) => !(savedByKey.get(w.key)?.secret && !values[w.key])),
  };
  const loadReady = assessment.capabilities.find((c) => c.capability === "load")?.ready ?? false;

  const same = (a?: string | null, b?: string | null) =>
    (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
  // A directory move is only possible for Azure accounts that are already pinned.
  const tenantMove =
    provider === "azure" &&
    ((!!pinnedTenantId && !!effective["tenantId"] && !same(pinnedTenantId, effective["tenantId"])) ||
      (!!pinnedSubscriptionId &&
        !!effective["subscriptionId"] &&
        !same(pinnedSubscriptionId, effective["subscriptionId"])));

  async function onSave() {
    setBusy(true);
    try {
      const payload = Object.fromEntries(
        Object.entries(effective).filter(([, v]) => v.trim() !== ""),
      );
      await saveFn({ data: { connectionId, payload, confirmTenantChange: tenantMove && confirmTenantChange } });
      await qc.invalidateQueries({ queryKey: ["credential-status"] });
      await qc.invalidateQueries({ queryKey: ["credential-summary"] });
      const deployReady = assessment.capabilities.find((c) => c.capability === "deploy")?.ready;
      setValues({});
      setConfirmTenantChange(false);
      setOpen(false);
      toast.success(
        deployReady
          ? "Credentials stored — loading and provisioning are both enabled"
          : "Credentials stored — loading is enabled, provisioning still needs the remaining values",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to store credentials");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {saved.length > 0 ? "View / edit credentials" : "Add credentials"}
      </Button>
    );
  }

  return (
    <div className="grid gap-4 border-t border-border/60 pt-4">
      <div>
        <div className="text-sm font-medium">{spec.name} credentials</div>
        <p className="text-xs text-muted-foreground mt-1">{spec.summary}</p>
      </div>

      <CapabilityChips assessment={assessment} />

      {spec.groups.map((group) => (
        <div key={group.id} className="rounded-md border border-border/60 p-3 space-y-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">{group.title}</span>
              <span className="text-[11px] font-mono text-muted-foreground">
                {group.requiredForCapability
                  ? group.capability === "load"
                    ? "required to load data"
                    : "required to deploy"
                  : "no extra credentials"}
              </span>
            </div>
            <p className="text-xs text-muted-foreground mt-1">{group.description}</p>
            <p className="text-xs text-muted-foreground mt-1">
              <span className="font-mono">Where:</span> {group.where}
            </p>
          </div>

          {group.fields.map((f) => {
            const warning = assessment.warnings.find((w) => w.key === f.key);
            const savedField = savedByKey.get(f.key);
            const storedSecret = savedField?.secret ?? false;
            return (
              <div key={f.key}>
                <Label htmlFor={`credential-${connectionId}-${f.key}`} helpLabel={f.label} help={[f.help, f.patternHint, f.placeholder ? `Example format: ${f.placeholder}.` : "", `Where to find it: ${group.where}.`, f.computed ? "Delta fills this in; do not type another ID." : storedSecret ? "Leave this blank to keep the saved secret." : ""].filter(Boolean).join(" ")} className="flex flex-wrap items-center gap-2">
                  <span>
                    {f.label}
                    {f.required ? <span className="text-primary"> *</span> : <span className="text-muted-foreground"> (optional)</span>}
                  </span>
                  {storedSecret && (
                    <span className="rounded border border-primary/40 px-1.5 py-0.5 text-[10px] font-mono text-primary">
                      SAVED ····{savedField?.hint}
                    </span>
                  )}
                  {savedField && !storedSecret && (
                    <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-mono text-muted-foreground">
                      SAVED
                    </span>
                  )}
                </Label>
                {f.computed ? (
                  <Input
                    id={`credential-${connectionId}-${f.key}`}
                    readOnly
                    disabled
                    className="font-mono text-xs"
                    placeholder="Filled in when the credentials are saved"
                    value={savedField?.value ?? ""}
                  />
                ) : f.textarea ? (
                  <Textarea
                    id={`credential-${connectionId}-${f.key}`}
                    rows={6}
                    className="font-mono text-xs"
                    placeholder={storedSecret ? "Saved — leave empty to keep it" : f.placeholder}
                    value={values[f.key] ?? effective[f.key] ?? ""}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                ) : (
                  <Input
                    id={`credential-${connectionId}-${f.key}`}
                    type={f.secret ? "password" : "text"}
                    placeholder={storedSecret ? "Saved — leave empty to keep it" : f.placeholder}
                    value={values[f.key] ?? effective[f.key] ?? ""}
                    onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                  />
                )}
                {f.help && <p className="text-[11px] text-muted-foreground mt-1">{f.help}</p>}
                {warning && <p className="text-[11px] text-amber-500 mt-1">{warning.message}</p>}
              </div>
            );
          })}
        </div>
      ))}

      {provider === "azure" && pinnedTenantId && (
        <div className="rounded-md border border-border/60 bg-muted/30 p-3 text-xs space-y-2">
          <div>
            This account is pinned to Azure directory <span className="font-mono">{pinnedTenantId}</span>
            {pinnedSubscriptionId ? (
              <>
                {" "}
                and subscription <span className="font-mono">{pinnedSubscriptionId}</span>
              </>
            ) : null}
            . Re-entering credentials keeps that directory, so a mistyped value can never switch accounts.
          </div>
          {tenantMove && (
            <label className="flex items-start gap-2 text-amber-500">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={confirmTenantChange}
                onChange={(e) => setConfirmTenantChange(e.target.checked)}
              />
              <span>
                The values you entered point at a different directory or subscription. Tick this to move this
                account there on purpose — otherwise clear the change, or add a separate Azure account instead.
              </span>
            </label>
          )}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={onSave} disabled={busy || !loadReady || (tenantMove && !confirmTenantChange)}>
          Save credentials
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
        {!loadReady && (
          <span className="text-[11px] text-muted-foreground">
            Still needed:{" "}
            {assessment.capabilities.find((c) => c.capability === "load")?.missing.map((m) => m.label).join(", ")}
          </span>
        )}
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
        <ul className="mt-2 space-y-2 text-sm">
          {steps.map((s, i) => (
            <li key={i} className={s.ok ? "text-muted-foreground" : "text-destructive"}>
              <span className="font-medium">{s.ok ? "Passed" : "Needs attention"} · {readableValue(s.step)}</span><div className="mt-0.5 break-words">{s.message}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
