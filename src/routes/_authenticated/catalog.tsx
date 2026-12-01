import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { AppShell } from "@/components/AppShell";
import { listCatalog } from "@/lib/platform.functions";
import { catalogDatasets } from "@/lib/datasets.functions";
import { Card } from "@/components/ui/card";
import { Diagram } from "@/components/Diagram";
import { SynapseCatalog } from "@/components/SynapseCatalog";
import { formatBytes } from "@/lib/governance";
import { ColumnTable, SampleRowsTable } from "@/components/DatasetSchema";
import { columnNamesFrom, summarizeColumns, type Row } from "@/lib/dataset-columns";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/catalog")({
  head: () => ({
    meta: [
      { title: "Data catalog & lineage · Delta" },
      {
        name: "description",
        content: "Browse every bronze, silver and gold object Delta created, with column schemas and end-to-end lineage.",
      },
      { property: "og:title", content: "Data catalog & lineage · Delta" },
      { property: "og:description", content: "Every warehouse object Delta created, with schemas and lineage." },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: CatalogPage,
});

const layerStyle: Record<string, string> = {
  bronze: "text-amber-500 border-amber-500/40",
  silver: "text-slate-300 border-slate-400/40",
  gold: "text-yellow-400 border-yellow-400/40",
};

function CatalogPage() {
  const fn = useServerFn(listCatalog);
  const datasetsFn = useServerFn(catalogDatasets);
  const { data } = useQuery({ queryKey: ["catalog"], queryFn: () => fn(), refetchInterval: 15000 });
  const { data: datasets } = useQuery({ queryKey: ["catalog-datasets"], queryFn: () => datasetsFn() });
  const [selected, setSelected] = useState<string | null>(null);
  const [openDataset, setOpenDataset] = useState<string | null>(null);

  const objects = data?.objects ?? [];
  const edges = data?.edges ?? [];

  const diagram = useMemo(() => {
    if (objects.length === 0) return null;
    const id = (s: string) => "n" + s.replace(/-/g, "").slice(0, 12);
    const lines = ["flowchart LR"];
    const byLayer: Record<string, typeof objects> = { bronze: [], silver: [], gold: [] };
    for (const o of objects) (byLayer[o.layer] ??= []).push(o);
    for (const [layer, objs] of Object.entries(byLayer)) {
      if (!objs?.length) continue;
      lines.push(`  subgraph ${layer.toUpperCase()}`);
      for (const o of objs) lines.push(`    ${id(o.id)}["${o.database_name}.${o.table_name}"]`);
      lines.push("  end");
    }
    for (const e of edges) {
      const label = (e.transform ?? "").slice(0, 28).replace(/"/g, "");
      if (e.source_object_id) lines.push(`  ${id(e.source_object_id)} -->|${label}| ${id(e.target_object_id)}`);
      else if (e.source_label)
        lines.push(`  ${id(e.target_object_id + "src")}[/"${e.source_label}"/] --> ${id(e.target_object_id)}`);
    }
    return lines.join("\n");
  }, [objects, edges]);

  const active = objects.find((o) => o.id === selected) ?? null;

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-5xl mx-auto space-y-6">
          <div>
            <h1 className="text-2xl font-semibold">Data catalog & lineage <SectionHelp title="Data catalog & lineage" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Browse cloud tables and source datasets, and see how data moves between them. Bronze is raw data, silver is cleaned data, and gold is reporting data.
            </p>
          </div>

          <SynapseCatalog />

          {objects.length === 0 && (
            <Card className="p-6 text-sm text-muted-foreground">
              No cloud tables catalogued yet. Load a dataset from a conversation to add your first table.
            </Card>
          )}

          {diagram && (
            <Card className="p-4 overflow-x-auto">
              <Diagram chart={diagram} title="How your data flows" />
            </Card>
          )}

          <div className="grid gap-3 md:grid-cols-2">
            {objects.map((o) => (
              <button key={o.id} onClick={() => setSelected(o.id === selected ? null : o.id)} className="text-left">
                <Card
                  className={cn(
                    "p-4 hover:border-primary/50 transition-colors h-full",
                    selected === o.id && "border-primary",
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-sm truncate">
                      {o.database_name}.{o.table_name}
                    </span>
                    <span
                      className={cn(
                        "text-[10px] uppercase tracking-widest border rounded px-1.5 py-0.5",
                        layerStyle[o.layer] ?? "",
                      )}
                    >
                      {o.layer}
                    </span>
                  </div>
                  <div className="text-xs text-muted-foreground mt-2 space-y-0.5">
                    <div>{o.provider.toUpperCase()} · {o.object_type}</div>
                    <div>
                      {formatBytes(o.size_bytes)} · {o.row_count ? `${o.row_count.toLocaleString()} rows` : "row count unknown"}
                    </div>
                    {o.last_loaded_at && <div>Last loaded {new Date(o.last_loaded_at).toLocaleString()}</div>}
                  </div>
                </Card>
              </button>
            ))}
          </div>

          {active && (
            <Card className="p-4">
              <div className="text-[10px] uppercase tracking-widest text-muted-foreground mb-2">
                Columns · {active.database_name}.{active.table_name}
              </div>
              {active.location && (
                <div className="font-mono text-xs text-muted-foreground mb-3 break-all">{active.location}</div>
              )}
              <div className="grid gap-1 sm:grid-cols-2">
                {(Array.isArray(active.columns) ? (active.columns as Array<Record<string, unknown>>) : []).map((c, i) => (
                  <div key={i} className="flex justify-between gap-3 font-mono text-xs border-b border-border/40 py-1">
                    <span className="truncate">{String(c["name"])}</span>
                    <span className="text-muted-foreground">{String(c["type"])}</span>
                  </div>
                ))}
              </div>
            </Card>
          )}

          <div className="pt-2">
            <h2 className="text-lg font-semibold">Source datasets</h2>
            <p className="text-sm text-muted-foreground mt-1">
              Every uploaded dataset in this workspace with its columns, sample rows and the pipelines built from it.
            </p>
          </div>

          {(datasets ?? []).length === 0 && (
            <Card className="p-6 text-sm text-muted-foreground">
              No datasets yet. Upload one in chat and it will be listed here.
            </Card>
          )}

          <div className="space-y-3">
            {(datasets ?? []).map((d) => {
              const stats = Array.isArray(d.columnStats) ? d.columnStats : [];
              const rows = (Array.isArray(d.sample_rows) ? (d.sample_rows as Row[]) : []) ?? [];
              const columns = summarizeColumns(stats, rows);
              const names = columnNamesFrom(stats, rows);
              const open = openDataset === d.id;
              return (
                <Card key={d.id} className="p-4">
                  <div className="flex items-start gap-3">
                    <button
                      className="text-left flex-1 min-w-0"
                      onClick={() => setOpenDataset(open ? null : d.id)}
                      aria-expanded={open}
                    >
                      <div className="flex items-center gap-2">
                        {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                        <span className="text-sm font-medium truncate">{d.name}</span>
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {(d.row_count ?? 0).toLocaleString()} rows · {d.column_count ?? columns.length} columns ·{" "}
                        {formatBytes(d.size_bytes)} · {readableValue(d.source_type)}
                      </div>
                      <div className="text-xs text-muted-foreground mt-1">
                        {d.pipelines.length
                          ? `Pipelines: ${d.pipelines.map((p) => `${p.name} (${p.provider.toUpperCase()}${p.enabled ? "" : ", paused"})`).join(", ")}`
                          : "No pipeline built from this dataset yet"}
                      </div>
                      {d.objects.length > 0 && (
                        <div className="text-xs text-muted-foreground mt-1">
                          Related tables and views: {d.objects.map((o) => `${o.layer}/${o.database_name}.${o.table_name}`).join(", ")}
                        </div>
                      )}
                    </button>
                    <Link
                      to="/datasets/$datasetId"
                      params={{ datasetId: d.id }}
                      className="text-xs text-muted-foreground hover:text-foreground shrink-0 underline"
                    >
                      Open
                    </Link>
                  </div>

                  {open && (
                    <div className="mt-4 space-y-3">
                      <ColumnTable
                        columns={columns}
                        note={stats.length ? "From the saved profile." : "Inferred from the stored sample rows."}
                      />
                      <SampleRowsTable columnNames={names} rows={rows} />
                    </div>
                  )}
                </Card>
              );
            })}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
