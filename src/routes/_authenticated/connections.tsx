import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { AppShell } from "@/components/AppShell";
import { listConnections, createConnection, deleteConnection } from "@/lib/plans.functions";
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
  const [provider, setProvider] = useState<"aws" | "gcp" | "azure">("aws");
  const [label, setLabel] = useState("");
  const [region, setRegion] = useState("");
  const [hint, setHint] = useState("");
  const [busy, setBusy] = useState(false);

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await createFn({ data: { provider, label, region: region || undefined, credentialHint: hint || undefined } });
      await qc.invalidateQueries({ queryKey: ["connections"] });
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
  }

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-3xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">Cloud connections</h1>
            <p className="text-sm text-muted-foreground mt-1">
              Register the AWS, GCP, and Azure accounts you want Delta to target. Actual credentials should be added as
              backend secrets before executing a load — Delta only stores metadata here.
            </p>
          </div>

          <Card className="p-5">
            <h2 className="text-sm font-semibold mb-3">Add connection</h2>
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
              <Button type="submit" disabled={busy || !label} className="justify-self-start">
                Save connection
              </Button>
            </form>
          </Card>

          <div className="space-y-2">
            {(conns ?? []).map((c) => (
              <Card key={c.id} className="p-4 flex items-center justify-between">
                <div>
                  <div className="font-medium">{c.label}</div>
                  <div className="text-xs text-muted-foreground font-mono">
                    {c.provider.toUpperCase()}
                    {c.region ? ` · ${c.region}` : ""}
                    {c.credential_hint ? ` · ${c.credential_hint}` : ""}
                  </div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => onDelete(c.id)}>
                  <Trash2 className="size-4" />
                </Button>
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
