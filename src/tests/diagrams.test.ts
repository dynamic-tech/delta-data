import { describe, expect, it } from "vitest";
import { deploymentDiagram, lineageDiagram, loadDiagram, pipelineDiagram } from "@/lib/diagrams";

describe("diagrams", () => {
  it("marks unexecuted pipeline steps as not created yet", () => {
    const out = pipelineDiagram({
      provider: "azure",
      bronze: { database: "delta_bronze", table: "orders" },
      steps: [
        { name: "silver", layer: "silver", target: { database: "delta_silver", table: "orders" }, executed: true, verified: true },
        { name: "gold", layer: "gold", target: { database: "delta_gold", table: "orders_mart" }, executed: false, verified: false },
      ],
    });
    expect(out).toContain("delta_silver.orders<br/>(verified)");
    expect(out).toContain("(not created yet)");
    expect(out).toMatchSnapshot();
  });

  it("shows a failed load's warehouse object as not created", () => {
    expect(loadDiagram({ provider: "aws", location: null, warehouse: null, status: "failed" })).toContain(
      "not created yet",
    );
  });

  it("says so when a deployment confirmed nothing", () => {
    expect(deploymentDiagram({ provider: "azure", resources: [] })).toContain("No resources confirmed yet");
  });

  it("reuses nodes across lineage edges", () => {
    const out = lineageDiagram([
      { source: "a", target: "b", transform: "silver" },
      { source: "b", target: "c", transform: null },
    ]);
    expect(out.match(/n1\[/g)?.length).toBe(1);
    expect(lineageDiagram([])).toContain("No lineage recorded yet");
  });
});
