import type { DeploySpec } from "./package";
import { assertResourceNames } from "@/lib/cloud/naming";

/** Validate names, not display labels or provider-issued identifiers. */
export function assertDeployResourceNames(spec: DeploySpec) {
  assertResourceNames(spec, ["bucket", "azureAccount", "azureResourceGroup", "azureKeyVault", "azureSynapseWorkspace"]);
  for (const target of [spec.bronze, spec.silver, spec.gold, ...spec.steps.map((step) => step.target)]) {
    if (target) assertResourceNames(target, ["database", "table"]);
  }
}