import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import { RefreshCw } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { listCatalog, createPipeline } from "@/lib/platform.functions";
import { listAzureAccounts } from "@/lib/cloud/readiness.functions";
import { scanSynapseCatalog } from "@/lib/synapse-catalog.functions";

/** Every table and view Delta has read from Synapse, with source and description; each can seed a pipeline. */
export function SynapseCatalog({ allowBuild = true }: { allowBuild?: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const accountsFn = useServerFn(listAzureAccounts);
  const catalogFn = useServerFn(listCatalog);
  const scanFn = useServerFn(scanSynapseCatalog);
  const createFn = useServerFn(createPipeline);
  const { data: accounts } = useQuery({ queryKey: ["azure-accounts"], queryFn: () => accountsFn() });
  const { data: catalog } = useQuery({ queryKey: ["catalog"], queryFn: () => catalogFn() });
  const [account, setAccount] = useState("");
  const [filter, setFilter] = useState("");
  const connectionId = account || accounts?.accounts[0]?.id || "";

  const items = useMemo(() => {
    const q = filter.toLowerCase();
    return (catalog?.objects ?? [])
      .filter((o) => o.provider === "azure" && o.external_workspace)
      .filter((o) =>
        !q ||
        `${o.external_workspace} ${o.database_name} ${o.table_name} ${o.description ?? ""} ${o.source ?? ""}`
          .toLowerCase()
          .includes(q),
      );
  }, [catalog, filter]);

  const scan = useMutation({
    mutationFn: () => scanFn({ data: { connectionId } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ["catalog"] });
      if (r.workspaces.length === 0) toast.message("No Synapse workspaces found for this Azure account.");
      for (const w of r.workspaces) {
        if (w.error) toast.error(`${w.workspace}: ${w.error}`);
        else toast.success(`${w.workspace}: ${w.tables} tables, ${w.views} views`);
      }
    },
    onError: (e: Error) => toast.error(e.message),
  });

  const build = useMutation({
    mutationFn: (id: string) => createFn({ data: { bronzeObjectId: id } }),
    onSuccess: (p) => {
      toast.success("Pipeline created from the Synapse object");
      const id = (p as { id?: string } | null)?.id;
      if (id) navigate({ to: "/pipelines/$pipelineId", params: { pipelineId: id } });
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <Card className="p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold">Synapse catalog</div>
          <p className="text-xs text-muted-foreground">
            Every table and view in your Synapse workspaces, read from Azure, with where it comes from.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <select
            className="h-9 rounded-md bg-background border border-input px-2 text-sm"
            value={connectionId}
            onChange={(e) => setAccount(e.target.value)}
          >
            {(accounts?.accounts ?? []).length === 0 && <option value="">No Azure accounts</option>}
            {(accounts?.accounts ?? []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
          <Button size="sm" onClick={() => scan.mutate()} disabled={!connectionId || scan.isPending}>
            <RefreshCw className={scan.isPending ? "animate-spin" : ""} />
            {scan.isPending ? "Reading Synapse…" : "Refresh from Synapse"}
          </Button>
        </div>
      </div>
      {scan.isPending && (
        <p className="text-xs text-muted-foreground">
          Azure runs a short read-only query in each workspace — this usually takes one to three minutes.
        </p>
      )}
      <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter by name, source or description" />
      {items.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing read from Synapse yet. Pick an Azure account and refresh.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-[10px] uppercase tracking-widest text-muted-foreground text-left">
              <tr>
                <th className="py-2 pr-3">Object</th>
                <th className="py-2 pr-3">Type</th>
                <th className="py-2 pr-3">Source</th>
                <th className="py-2 pr-3">Description</th>
                {allowBuild && <th className="py-2" />}
              </tr>
            </thead>
            <tbody>
              {items.map((o) => (
                <tr key={o.id} className="border-t border-border/50 align-top">
                  <td className="py-2 pr-3">
                    <div className="font-mono text-xs break-all">
                      {o.database_name}.{o.table_name}
                    </div>
                    <div className="text-[11px] text-muted-foreground">{o.external_workspace}</div>
                  </td>
                  <td className="py-2 pr-3 text-xs capitalize whitespace-nowrap">
                    {o.object_type} · {o.layer}
                  </td>
                  <td className="py-2 pr-3 font-mono text-[11px] text-muted-foreground break-all max-w-[16rem]">
                    {o.source}
                  </td>
                  <td className="py-2 pr-3 text-xs">{o.description}</td>
                  {allowBuild && (
                    <td className="py-2">
                      <Button size="sm" variant="outline" disabled={build.isPending} onClick={() => build.mutate(o.id)}>
                        Build pipeline
                      </Button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
