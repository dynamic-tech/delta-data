import { assertResourceNames } from "@/lib/cloud/naming";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { AppShell } from "@/components/AppShell";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SectionHelp } from "@/components/HelpText";
import { Badge } from "@/components/ui/badge";
import { Checkbox } from "@/components/ui/checkbox";
import { DeployPanel } from "@/components/DeployPanel";
import { SynapseCatalog } from "@/components/SynapseCatalog";
import { ColumnTable, SampleRowsTable } from "@/components/DatasetSchema";
import { summarizeColumns, type Row } from "@/lib/dataset-columns";
import { catalogDatasets } from "@/lib/datasets.functions";
import { createPipelineFromDataset } from "@/lib/platform.functions";
import { listConnections } from "@/lib/plans.functions";
import { describeCron, isValidCron } from "@/lib/pipelines/cron";

export const Route = createFileRoute("/_authenticated/pipelines/new")({
  head: () => ({
    meta: [
      { title: "Build a pipeline from a dataset · Delta" },
      {
        name: "description",
        content:
          "Turn any uploaded dataset into a real bronze/silver/gold deployment, then write the Terraform straight to AWS, Google Cloud or Azure.",
      },
      { property: "og:title", content: "Build a pipeline from a dataset · Delta" },
      {
        property: "og:description",
        content: "Pick a dataset, edit the medallion layers and deploy to your own cloud account.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary" },
    ],
  }),
  component: NewPipelinePage,
});

const AGGS = ["sum", "avg", "min", "max", "count", "count_distinct"] as const;
type Agg = (typeof AGGS)[number];
const AGG_LABELS: Record<Agg, string> = { sum: "Total", avg: "Average", min: "Minimum", max: "Maximum", count: "Count", count_distinct: "Count unique values" };

const PROVIDERS = [
  { id: "aws", label: "Amazon (S3 + Glue + Athena)" },
  { id: "gcp", label: "Google Cloud (GCS + BigQuery)" },
  { id: "azure", label: "Azure (ADLS + Synapse)" },
] as const;

function slug(s: string) {
  return s.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_|_$/g, "");
}

function NewPipelinePage() {
  const datasetsFn = useServerFn(catalogDatasets);
  const connsFn = useServerFn(listConnections);
  const createFn = useServerFn(createPipelineFromDataset);

  const { data: datasets } = useQuery({ queryKey: ["catalog-datasets"], queryFn: () => datasetsFn() });
  const { data: connections } = useQuery({ queryKey: ["connections"], queryFn: () => connsFn() });

  const [datasetId, setDatasetId] = useState("");
  const [provider, setProvider] = useState<"aws" | "gcp" | "azure">("aws");
  const [connectionId, setConnectionId] = useState("");
  const [name, setName] = useState("");
  const [bronzeDb, setBronzeDb] = useState("delta_bronze");
  const [silverDb, setSilverDb] = useState("delta_silver");
  const [goldDb, setGoldDb] = useState("delta_gold");
  const [bucket, setBucket] = useState("");
  const [prefix, setPrefix] = useState("bronze");
  const [dedupeKeys, setDedupeKeys] = useState<string[]>([]);
  const [orderBy, setOrderBy] = useState("");
  const [dimensions, setDimensions] = useState<string[]>([]);
  const [measures, setMeasures] = useState<{ column: string; agg: Agg }[]>([]);
  const [incrementalMode, setIncrementalMode] = useState<"full_refresh" | "merge" | "append">("full_refresh");
  const [watermark, setWatermark] = useState("");
  const [cron, setCron] = useState("");
  const [created, setCreated] = useState<{ id: string; name: string } | null>(null);

  const dataset = (datasets ?? []).find((d) => d.id === datasetId);
  const sampleRows = useMemo<Row[]>(
    () => (Array.isArray(dataset?.sample_rows) ? (dataset.sample_rows as Row[]) : []),
    [dataset],
  );
  const columns = useMemo(
    () => (dataset ? summarizeColumns(dataset.columnStats ?? [], sampleRows) : []),
    [dataset, sampleRows],
  );
  const numericColumns = columns.filter((c) => c.type === "number" || c.type === "integer" || c.type === "float");
  const providerConnections = (connections ?? []).filter((c) => c.provider === provider);

  function pickDataset(id: string) {
    setDatasetId(id);
    setCreated(null);
    const ds = (datasets ?? []).find((d) => d.id === id);
    if (ds) {
      setName(`${ds.name} medallion`);
      setBucket(`delta${slug(ds.name).replace(/_/g, "")}`);
      setDedupeKeys([]);
      setDimensions([]);
      setMeasures([]);
      setOrderBy("");
      setWatermark("");
    }
  }

  const toggle = (list: string[], set: (v: string[]) => void, value: string) =>
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  const create = useMutation({
    mutationFn: async () => {
      if (!datasetId) throw new Error("Pick a dataset first.");
      assertResourceNames({ bucket, bronzeDb, silverDb, goldDb }, ["bucket", "bronzeDb", "silverDb", "goldDb"]);
      if (cron && !isValidCron(cron)) throw new Error("That schedule isn't a valid 5-field cron expression.");
      return createFn({
        data: {
          datasetId,
          provider,
          connectionId: connectionId || null,
          name: name || undefined,
          bronzeDatabase: bronzeDb || undefined,
          bronzeTable: dataset ? slug(dataset.name) : undefined,
          silverDatabase: silverDb || undefined,
          goldDatabase: goldDb || undefined,
          bucket: bucket || undefined,
          prefix: prefix || undefined,
          dedupeKeys,
          orderBy: orderBy || null,
          dimensions,
          measures,
          incrementalMode,
          mergeKeys: incrementalMode === "merge" ? dedupeKeys : [],
          watermarkColumn: incrementalMode === "append" ? watermark || null : null,
          scheduleCron: cron || null,
        },
      });
    },
    onSuccess: (p) => {
      setCreated({ id: p.id, name: p.name });
      toast.success("Pipeline created — deploy it below.");
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return (
    <AppShell>
      <div className="flex-1 overflow-y-auto p-6 md:p-10">
        <div className="mx-auto max-w-5xl space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 className="text-2xl font-semibold">Build a pipeline from a dataset <SectionHelp title="Build a pipeline from a dataset" /></h1>
              <p className="text-sm text-muted-foreground">
                Choose a dataset, set up its raw, cleaned, and reporting layers, then deploy it to your cloud account.
              </p>
            </div>
            <Button variant="outline" asChild>
              <Link to="/pipelines">All pipelines</Link>
            </Button>
          </div>

          <SynapseCatalog />

          {/* 1. Dataset */}
          <Card className="space-y-3 p-5">
            <h2 className="text-sm font-semibold">1 · Dataset</h2>
            {(datasets ?? []).length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No datasets yet — upload one in a conversation and Delta will profile it first.
              </p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {(datasets ?? []).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => pickDataset(d.id)}
                    className={`rounded-md border px-3 py-2 text-left text-sm transition ${
                      datasetId === d.id ? "border-primary bg-primary/10" : "hover:bg-muted"
                    }`}
                  >
                    <span className="block font-medium">{d.name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {d.row_count ?? "—"} rows · {d.column_count ?? (d.columnStats ?? []).length} columns
                    </span>
                  </button>
                ))}
              </div>
            )}
          </Card>

          {dataset && (
            <>
              <Card className="space-y-4 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold">2 · Columns detected</h2>
                  <Badge variant="secondary">{columns.length} columns</Badge>
                </div>
                <ColumnTable columns={columns} />
                {sampleRows.length > 0 && (
                  <div className="space-y-2">
                    <p className="text-xs font-medium text-muted-foreground">Sample rows</p>
                    <SampleRowsTable rows={sampleRows} columnNames={columns.map((c) => c.name)} />
                  </div>
                )}
              </Card>

              <Card className="space-y-5 p-5">
                <h2 className="text-sm font-semibold">3 · Pipeline editor</h2>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-name">Pipeline name</Label>
                    <Input id="pipeline-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="Daily sales summary" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-provider">Cloud provider</Label>
                    <select
                      id="pipeline-provider"
                      className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                      value={provider}
                      onChange={(e) => {
                        setProvider(e.target.value as "aws" | "gcp" | "azure");
                        setConnectionId("");
                      }}
                    >
                      {PROVIDERS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-connection">Cloud account</Label>
                    <select
                      id="pipeline-connection"
                      className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                      value={connectionId}
                      onChange={(e) => setConnectionId(e.target.value)}
                    >
                      <option value="">Choose later</option>
                      {providerConnections.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label} {c.scope === "user" ? "(personal)" : "(shared)"}
                        </option>
                      ))}
                    </select>
                    {providerConnections.length === 0 && (
                      <p className="text-xs text-muted-foreground">
                        No accounts saved for this provider —{" "}
                        <Link to="/connections" className="underline">
                          add one
                        </Link>{" "}
                        to deploy.
                      </p>
                    )}
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-storage">Landing bucket / container</Label>
                    <Input id="pipeline-storage" value={bucket} onChange={(e) => setBucket(e.target.value)} placeholder="deltasalesdata" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-folder">Bronze path prefix</Label>
                    <Input id="pipeline-folder" value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="bronze/sales" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-bronze">Bronze database</Label>
                    <Input id="pipeline-bronze" value={bronzeDb} onChange={(e) => setBronzeDb(e.target.value)} placeholder="delta_bronze" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-silver">Silver database</Label>
                    <Input id="pipeline-silver" value={silverDb} onChange={(e) => setSilverDb(e.target.value)} placeholder="delta_silver" />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-gold">Gold database</Label>
                    <Input id="pipeline-gold" value={goldDb} onChange={(e) => setGoldDb(e.target.value)} placeholder="delta_gold" />
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>De-duplicate on</Label>
                  <div className="flex flex-wrap gap-3">
                    {columns.map((c) => (
                      <label key={c.name} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={dedupeKeys.includes(c.name)}
                          onCheckedChange={() => toggle(dedupeKeys, setDedupeKeys, c.name)}
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                  {dedupeKeys.length > 0 && (
                    <div className="space-y-1.5">
                      <Label htmlFor="pipeline-order">Keep the row with the latest</Label>
                      <select
                        id="pipeline-order"
                        className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                        value={orderBy}
                        onChange={(e) => setOrderBy(e.target.value)}
                      >
                        <option value="">First row seen</option>
                        {columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <Label>Gold dimensions (group by)</Label>
                  <div className="flex flex-wrap gap-3">
                    {columns.map((c) => (
                      <label key={c.name} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={dimensions.includes(c.name)}
                          onCheckedChange={() => toggle(dimensions, setDimensions, c.name)}
                        />
                        {c.name}
                      </label>
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <Label>Gold measures</Label>
                  {measures.map((m, i) => (
                    <div key={`${m.column}-${i}`} className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label={`Calculation ${i + 1}`}
                        className="h-9 rounded-md border bg-background px-2 text-sm"
                        value={m.agg}
                        onChange={(e) =>
                          setMeasures(measures.map((x, j) => (j === i ? { ...x, agg: e.target.value as Agg } : x)))
                        }
                      >
                        {AGGS.map((a) => (
                          <option key={a} value={a}>
                            {AGG_LABELS[a]}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label={`Column for calculation ${i + 1}`}
                        className="h-9 rounded-md border bg-background px-2 text-sm"
                        value={m.column}
                        onChange={(e) =>
                          setMeasures(measures.map((x, j) => (j === i ? { ...x, column: e.target.value } : x)))
                        }
                      >
                        {columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      <Button variant="ghost" size="sm" onClick={() => setMeasures(measures.filter((_, j) => j !== i))}>
                        Remove
                      </Button>
                    </div>
                  ))}
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      setMeasures([
                        ...measures,
                        { column: (numericColumns[0] ?? columns[0])?.name ?? "", agg: numericColumns.length ? "sum" : "count" },
                      ])
                    }
                    disabled={columns.length === 0}
                  >
                    Add measure
                  </Button>
                </div>

                <div className="grid gap-4 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-update-mode">Load mode</Label>
                    <select
                      id="pipeline-update-mode"
                      className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                      value={incrementalMode}
                      onChange={(e) => setIncrementalMode(e.target.value as "full_refresh" | "merge" | "append")}
                    >
                      <option value="full_refresh">Replace all output each run (full refresh)</option>
                      <option value="merge">Update matching records (merge)</option>
                      <option value="append">Add new records (append)</option>
                    </select>
                  </div>
                  {incrementalMode === "append" && (
                    <div className="space-y-1.5">
                      <Label htmlFor="pipeline-watermark">Watermark column</Label>
                      <select
                        id="pipeline-watermark"
                        className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                        value={watermark}
                        onChange={(e) => setWatermark(e.target.value)}
                      >
                        <option value="">Pick a column</option>
                        {columns.map((c) => (
                          <option key={c.name} value={c.name}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <Label htmlFor="pipeline-cron">Schedule (cron, optional)</Label>
                    <Input id="pipeline-cron" value={cron} onChange={(e) => setCron(e.target.value)} placeholder="0 3 * * *" />
                    <p className="text-xs text-muted-foreground">Example: 0 3 * * * runs daily at 03:00 UTC. Leave blank for manual runs.</p>
                    {cron && (
                      <p className="text-xs text-muted-foreground">
                        {isValidCron(cron) ? describeCron(cron) : "Enter five fields: minute, hour, day, month, weekday."}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <Button onClick={() => create.mutate()} disabled={create.isPending}>
                    {create.isPending ? "Creating…" : created ? "Recreate pipeline" : "Create pipeline"}
                  </Button>
                  {created && (
                    <Button variant="outline" asChild>
                      <Link to="/pipelines/$pipelineId" params={{ pipelineId: created.id }}>
                        Open {created.name}
                      </Link>
                    </Button>
                  )}
                </div>
              </Card>
            </>
          )}

          {created && (
            <div className="space-y-2">
              <h2 className="text-sm font-semibold">4 · Deploy</h2>
              <DeployPanel pipelineId={created.id} title="Deploy this pipeline to your cloud" />
            </div>
          )}
        </div>
      </div>
    </AppShell>
  );
}
