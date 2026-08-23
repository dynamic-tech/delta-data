/**
 * Downloadable PDF summary of a stress run: fixtures, thresholds, quality
 * findings, runtime metrics and cross-cloud cost breakdowns.
 * jsPDF is imported dynamically so it never enters the SSR graph.
 */
import type { StressResult } from "@/lib/stress/harness";

const usd = (n: number) => `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;

export async function downloadStressReport(results: StressResult[], fileName = "delta-stress-report.pdf") {
  const { jsPDF } = await import("jspdf");
  const autoTable = (await import("jspdf-autotable")).default;

  const doc = new jsPDF({ unit: "pt", format: "a4" });
  const generatedAt = new Date().toISOString().replace("T", " ").slice(0, 19);
  const passed = results.filter((r) => r.passed).length;
  const totalChecks = results.reduce((a, r) => a + r.checks.length, 0);
  const failedChecks = results.reduce((a, r) => a + r.checks.filter((c) => !c.passed).length, 0);

  doc.setFontSize(20);
  doc.text("Delta — Stress Fixture Report", 40, 56);
  doc.setFontSize(10);
  doc.setTextColor(110);
  doc.text(`Generated ${generatedAt} UTC`, 40, 74);
  doc.text(
    `${results.length} fixtures · ${passed} passing · ${totalChecks - failedChecks}/${totalChecks} threshold checks passed`,
    40,
    90,
  );
  doc.setTextColor(0);

  autoTable(doc, {
    startY: 110,
    head: [["Fixture", "Rows", "Cols", "Max null %", "Dupe %", "Top card.", "Runtime ms", "Cheapest", "Result"]],
    body: results.map((r) => [
      r.fixture,
      r.metrics.rows.toLocaleString(),
      String(r.metrics.columns),
      r.quality.maxNullPct.toFixed(2),
      r.quality.duplicatePct.toFixed(2),
      r.quality.topCardinality.toLocaleString(),
      r.metrics.totalMs.toFixed(1),
      `${r.cheapest} ${usd(Math.min(...r.costs.map((c) => c.total)))}`,
      r.passed ? "PASS" : "FAIL",
    ]),
    styles: { fontSize: 8, cellPadding: 4 },
    headStyles: { fillColor: [24, 24, 27] },
    theme: "grid",
  });

  for (const r of results) {
    doc.addPage();
    doc.setFontSize(14);
    doc.text(r.fixture, 40, 52);
    doc.setFontSize(9);
    doc.setTextColor(110);
    doc.text(`${r.fileName} · schema ${r.schema} · ${r.passed ? "PASS" : "FAIL"}`, 40, 68);
    doc.setTextColor(0);

    autoTable(doc, {
      startY: 84,
      head: [["Threshold check", "Actual", "Bound", "Result"]],
      body: r.checks.map((c) => [c.label, String(c.actual), c.bound, c.passed ? "PASS" : "FAIL"]),
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [24, 24, 27] },
      theme: "grid",
    });

    autoTable(doc, {
      head: [["Quality finding", "Value"]],
      body: [
        ["Average null rate (%)", r.quality.avgNullPct.toFixed(2)],
        ["Worst column null rate (%)", r.quality.maxNullPct.toFixed(2)],
        ["Duplicate rows (%)", r.quality.duplicatePct.toFixed(2)],
        ["Highest column cardinality", r.quality.topCardinality.toLocaleString()],
        ["Constant columns", String(r.quality.constantColumns)],
        ["Numeric columns", String(r.quality.numericColumns)],
        ["Issues surfaced", String(r.quality.issueCount)],
        ["Cleaning proposals (safe / destructive)", `${r.quality.safeProposals} / ${r.quality.destructiveProposals}`],
      ],
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [24, 24, 27] },
      theme: "grid",
    });

    autoTable(doc, {
      head: [["Cloud", "Storage", "Query", "Compute", "ETL", "Egress", "Overhead", "Total", "Diff vs cheapest"]],
      body: r.costs.map((c) => [
        c.cloud.toUpperCase(),
        usd(c.storage),
        usd(c.query),
        usd(c.compute),
        usd(c.etl),
        usd(c.egress),
        usd(c.overhead),
        usd(c.total),
        c.deltaVsCheapestUsd === 0 ? "cheapest" : `${usd(c.deltaVsCheapestUsd)} (+${c.deltaVsCheapestPct}%)`,
      ]),
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [24, 24, 27] },
      theme: "grid",
    });

    autoTable(doc, {
      head: [["Phase", "Milliseconds"]],
      body: [
        ...r.metrics.timings.map((t) => [t.phase, t.ms.toFixed(2)]),
        ["total", r.metrics.totalMs.toFixed(2)],
        ["cells profiled / second", r.metrics.cellsPerSecond.toLocaleString()],
        ["fixture size (MB)", r.metrics.peakStringMb.toFixed(3)],
        ["generated SQL (chars)", r.metrics.generatedSqlChars.toLocaleString()],
        ["generated artifacts (chars)", r.metrics.generatedArtifactChars.toLocaleString()],
      ],
      styles: { fontSize: 8, cellPadding: 4 },
      headStyles: { fillColor: [24, 24, 27] },
      theme: "grid",
    });
  }

  doc.save(fileName);
}
