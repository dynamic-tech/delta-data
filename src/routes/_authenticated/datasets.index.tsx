import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AppShell } from "@/components/AppShell";
import { listDatasets } from "@/lib/datasets.functions";
import { Card } from "@/components/ui/card";
import { Table2 } from "lucide-react";
import { PublicDatasetImport } from "@/components/PublicDatasetImport";
import { SectionHelp } from "@/components/HelpText";
import { readableValue } from "@/lib/ui-guidance";

export const Route = createFileRoute("/_authenticated/datasets/")({
  head: () => ({
    meta: [
      { title: "Dataset explorer · Delta" },
      {
        name: "description",
        content: "Browse every dataset in your workspace with its columns, data types, and sample rows.",
      },
      { property: "og:title", content: "Dataset explorer · Delta" },
      {
        property: "og:description",
        content: "Browse every dataset in your workspace with its columns, data types, and sample rows.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: DatasetsPage,
});

function formatBytes(n: number | null) {
  if (!n) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function DatasetsPage() {
  const listFn = useServerFn(listDatasets);
  const { data: datasets, isLoading } = useQuery({ queryKey: ["datasets"], queryFn: () => listFn({ data: {} }) });

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="max-w-4xl mx-auto space-y-4">
          <div>
            <h1 className="text-2xl font-semibold">Dataset explorer <SectionHelp title="Dataset explorer" /></h1>
            <p className="text-sm text-muted-foreground mt-1">
              Every dataset shared in this workspace. Open one to inspect its columns, data types, and sample rows.
            </p>
          </div>

          <PublicDatasetImport />
          {isLoading && <div className="text-sm text-muted-foreground">Loading datasets…</div>}

          {(datasets ?? []).map((d) => (
            <Link key={d.id} to="/datasets/$datasetId" params={{ datasetId: d.id }}>
              <Card className="p-4 hover:border-primary/50 transition-colors">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <Table2 className="size-4 text-primary shrink-0" />
                    <span className="font-medium truncate">{d.name}</span>
                  </div>
                  <span className="text-xs text-muted-foreground shrink-0">{readableValue(d.source_type)}</span>
                </div>
                <div className="text-xs text-muted-foreground mt-2 flex flex-wrap gap-x-4 gap-y-1">
                  <span>{d.row_count ?? "—"} rows</span>
                  <span>{d.column_count ?? "—"} columns</span>
                  <span>{formatBytes(d.size_bytes)}</span>
                  <span>{new Date(d.created_at).toLocaleString()}</span>
                </div>
              </Card>
            </Link>
          ))}

          {!isLoading && (datasets ?? []).length === 0 && (
            <div className="text-sm text-muted-foreground">
              No datasets yet. Upload a file in a conversation or import a public dataset above.
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
