/**
 * Pure Mermaid builders. Every label says whether the object was confirmed by the
 * provider ("verified") or only planned, so no diagram implies something exists.
 */
function id(prefix: string, i: number) {
  return `${prefix}${i}`;
}

function esc(v: string) {
  return v.replace(/"/g, "'").replace(/[\r\n]+/g, " ").slice(0, 80);
}

export type DiagramStep = {
  name: string;
  layer: string;
  target?: { database: string; table: string };
  executed?: boolean;
  verified?: boolean;
  engine?: string;
};

/** bronze → silver → gold flow for a pipeline, marking which steps really ran. */
export function pipelineDiagram(params: {
  provider: string;
  bronze?: { database: string; table: string } | null;
  steps: DiagramStep[];
}): string {
  const lines = ["flowchart LR"];
  const bronzeLabel = params.bronze
    ? `${params.bronze.database}.${params.bronze.table}`
    : "bronze (landing)";
  lines.push(`  bronze["Bronze<br/>${esc(bronzeLabel)}"]`);
  let prev = "bronze";
  params.steps.forEach((s, i) => {
    const node = id("s", i);
    const target = s.target ? `${s.target.database}.${s.target.table}` : s.name;
    const state = s.verified ? "verified" : s.executed ? "ran" : "not created yet";
    lines.push(`  ${node}["${esc(s.layer)}<br/>${esc(target)}<br/>(${state})"]`);
    lines.push(`  ${prev} --> ${node}`);
    if (s.verified) lines.push(`  style ${node} stroke:#34d399`);
    else if (!s.executed) lines.push(`  style ${node} stroke:#f87171,stroke-dasharray: 4 3`);
    prev = node;
  });
  lines.push(`  ${prev} --> bi["BI / analytics on ${esc(params.provider.toUpperCase())}"]`);
  return lines.join("\n");
}

/** Source file → storage → warehouse object for one load run. */
export function loadDiagram(params: {
  provider: string;
  location?: string | null;
  warehouse?: string | null;
  status: string;
}): string {
  const ok = params.status === "succeeded";
  const lines = [
    "flowchart LR",
    `  file["Uploaded dataset"]`,
    `  store["${esc(params.provider.toUpperCase())} storage<br/>${esc(params.location ?? "not created yet")}"]`,
    `  wh["Catalogued table<br/>${esc(params.warehouse ?? "not created yet")}<br/>(${ok ? "verified" : params.status})"]`,
    "  file --> store --> wh",
  ];
  if (ok) lines.push("  style wh stroke:#34d399");
  else lines.push("  style wh stroke:#f87171,stroke-dasharray: 4 3");
  return lines.join("\n");
}

/** What a deployment actually created in the provider account. */
export function deploymentDiagram(params: {
  provider: string;
  providerStatus?: string;
  resources: Array<{ name: string; type: string; state: string }>;
}): string {
  const lines = ["flowchart TB", `  acct["${esc(params.provider.toUpperCase())} account<br/>${esc(params.providerStatus ?? "unknown")}"]`];
  if (params.resources.length === 0) {
    lines.push(`  none["No resources confirmed yet"]`, "  acct --> none", "  style none stroke:#f87171,stroke-dasharray: 4 3");
    return lines.join("\n");
  }
  params.resources.forEach((r, i) => {
    const node = id("r", i);
    lines.push(`  ${node}["${esc(r.type)}<br/>${esc(r.name)}<br/>(${esc(r.state)})"]`);
    lines.push(`  acct --> ${node}`);
    if (r.state === "healthy") lines.push(`  style ${node} stroke:#34d399`);
    else if (r.state === "missing" || r.state === "failed")
      lines.push(`  style ${node} stroke:#f87171,stroke-dasharray: 4 3`);
  });
  return lines.join("\n");
}

/** Catalog lineage edges as a graph. */
export function lineageDiagram(edges: Array<{ source: string; target: string; transform?: string | null }>): string {
  if (edges.length === 0) return 'flowchart LR\n  empty["No lineage recorded yet"]';
  const lines = ["flowchart LR"];
  const seen = new Map<string, string>();
  const node = (label: string) => {
    const existing = seen.get(label);
    if (existing) return existing;
    const n = id("n", seen.size);
    seen.set(label, n);
    lines.push(`  ${n}["${esc(label)}"]`);
    return n;
  };
  for (const e of edges) {
    const a = node(e.source);
    const b = node(e.target);
    lines.push(e.transform ? `  ${a} -->|${esc(e.transform)}| ${b}` : `  ${a} --> ${b}`);
  }
  return lines.join("\n");
}
