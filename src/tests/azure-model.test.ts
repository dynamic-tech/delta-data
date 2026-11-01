import { describe, expect, it } from "vitest";
import { BUILTIN_ROLES, effectiveRoles, parseAzureError, parseResourceId, roleAssignCommand, roleNameFromDefinitionId, scopeCovers } from "@/lib/cloud/azure-model";

const sub = "/subscriptions/11111111-1111-1111-1111-111111111111";
const rg = `${sub}/resourceGroups/delta-rg`;
const sp = "aaaaaaaa-0000-0000-0000-000000000001";
const grp = "bbbbbbbb-0000-0000-0000-000000000002";
const def = (r: keyof typeof BUILTIN_ROLES) => `${sub}/providers/Microsoft.Authorization/roleDefinitions/${BUILTIN_ROLES[r]}`;

describe("azure model", () => {
  it("parses resource ids", () => {
    const p = parseResourceId(`${rg}/providers/Microsoft.Storage/storageAccounts/lake/blobServices/default`);
    expect(p).toMatchObject({ resourceGroup: "delta-rg", provider: "Microsoft.Storage", types: ["storageAccounts", "blobServices"], names: ["lake", "default"] });
  });
  it("resolves role names by GUID", () => {
    expect(roleNameFromDefinitionId(def("Contributor"))).toBe("Contributor");
    expect(roleNameFromDefinitionId("nope")).toBeNull();
  });
  it("applies scope inheritance", () => {
    expect(scopeCovers(sub, rg)).toBe(true);
    expect(scopeCovers(rg, sub)).toBe(false);
  });
  it("counts direct, inherited and group roles but ignores other principals", () => {
    const eff = effectiveRoles(
      [
        { principalId: sp, roleDefinitionId: def("Contributor"), scope: sub },
        { principalId: grp, principalType: "Group", roleDefinitionId: def("User Access Administrator"), scope: rg },
        { principalId: "someone-else", roleDefinitionId: def("Owner"), scope: rg },
      ],
      [sp, grp],
      rg,
    );
    expect(eff.canWrite).toBe(true);
    expect(eff.canAssignRoles).toBe(true);
    expect(eff.held.find((h) => h.role === "User Access Administrator")?.viaGroup).toBe(true);
    expect(eff.held.some((h) => h.role === "Owner")).toBe(false);
  });
  it("uses object id in fix commands", () => {
    expect(roleAssignCommand(sp, "client", "Contributor", rg)).toContain(`--assignee-object-id ${sp}`);
  });
  it("finds the most specific nested error", () => {
    const e = parseAzureError({ error: { code: "DeploymentFailed", message: "x", details: [{ code: "PrincipalNotFound", message: "not yet" }] } }, 400);
    expect(e.code).toBe("PrincipalNotFound");
    expect(e.retryable).toBe(true);
  });

  it("parses string-wrapped deployment operation errors", () => {
    const error = parseAzureError(JSON.stringify({ error: { code: "DeploymentFailed", details: [{ code: "PrincipalNotFound", message: "Identity is replicating" }] } }));
    expect(error).toMatchObject({ code: "PrincipalNotFound", retryable: true });
    expect(parseAzureError({ error: { code: "Failed", details: "not an array" } }).code).toBe("Failed");
  });
});
