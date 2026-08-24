/**
 * Local (browser) history of stress runs so the lab can compare runs
 * side by side and raise alerts against a previous baseline.
 */
import type { StressResult } from "@/lib/stress/harness";

export type StressRun = {
  id: string;
  label: string;
  at: string;
  tuned: boolean;
  params: Record<string, number> | null;
  results: StressResult[];
};

const KEY = "delta.stress.runs.v1";
const MAX_RUNS = 20;

function read(): StressRun[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? (JSON.parse(raw) as StressRun[]) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function write(runs: StressRun[]) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(KEY, JSON.stringify(runs.slice(0, MAX_RUNS)));
  } catch {
    /* quota — drop oldest and retry once */
    try {
      localStorage.setItem(KEY, JSON.stringify(runs.slice(0, 5)));
    } catch {
      /* give up silently */
    }
  }
}

export function listStressRuns(): StressRun[] {
  return read();
}

export function getStressRun(id: string): StressRun | undefined {
  return read().find((r) => r.id === id);
}

export function saveStressRun(run: Omit<StressRun, "id" | "at" | "label"> & { label?: string }): StressRun {
  const runs = read();
  const at = new Date().toISOString();
  const full: StressRun = {
    id: `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`,
    at,
    label: run.label ?? `${run.tuned ? "Tuned" : "Seeded"} · ${at.replace("T", " ").slice(0, 19)}Z`,
    tuned: run.tuned,
    params: run.params,
    results: run.results,
  };
  write([full, ...runs]);
  return full;
}

export function deleteStressRun(id: string) {
  write(read().filter((r) => r.id !== id));
}

export function clearStressRuns() {
  write([]);
}

export function runTotals(run: StressRun) {
  const results = run.results;
  const checks = results.flatMap((r) => r.checks);
  const cheapest = results.reduce((a, r) => a + Math.min(...r.costs.map((c) => c.total)), 0);
  const dearest = results.reduce((a, r) => a + Math.max(...r.costs.map((c) => c.total)), 0);
  return {
    fixtures: results.length,
    passing: results.filter((r) => r.passed).length,
    checks: checks.length,
    checksPassing: checks.filter((c) => c.passed).length,
    runtimeMs: +results.reduce((a, r) => a + r.metrics.totalMs, 0).toFixed(1),
    rows: results.reduce((a, r) => a + r.metrics.rows, 0),
    cells: results.reduce((a, r) => a + r.metrics.cells, 0),
    cheapestTotal: cheapest,
    dearestTotal: dearest,
  };
}
