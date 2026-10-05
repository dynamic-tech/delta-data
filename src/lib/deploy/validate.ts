/**
 * Static validation of the generated deployment code.
 *
 * Runs before every deployment, and again after a failed one, so broken or
 * half-filled Terraform / YAML / ARM never reaches a cloud account.
 *
 * Pure module — shared by the server and the tests.
 */

export type ValidationIssue = {
  file: string;
  level: "error" | "warning";
  message: string;
};

export type ValidationReport = {
  ok: boolean;
  checked: number;
  issues: ValidationIssue[];
};

export type DeployFileInput = { filename: string; content: string };

const PLACEHOLDER = /(<REPLACE[^>]*>|REPLACE_ME|YOUR_[A-Z_]{3,}|TODO:)/;

function counts(text: string, open: string, close: string) {
  let o = 0;
  let c = 0;
  for (const ch of text) {
    if (ch === open) o++;
    else if (ch === close) c++;
  }
  return [o, c] as const;
}

function checkTerraform(file: DeployFileInput, push: (level: ValidationIssue["level"], message: string) => void) {
  const stripped = file.content.replace(/#[^\n]*/g, "").replace(/\/\/[^\n]*/g, "");
  const [ob, cb] = counts(stripped, "{", "}");
  if (ob !== cb) push("error", `Unbalanced braces: ${ob} "{" against ${cb} "}".`);
  const [obr, cbr] = counts(stripped, "[", "]");
  if (obr !== cbr) push("error", `Unbalanced brackets: ${obr} "[" against ${cbr} "]".`);
  const quotes = (stripped.match(/"/g) ?? []).length;
  if (quotes % 2 !== 0) push("error", "Odd number of double quotes — a string is left open.");
  if (!/^\s*(terraform|provider|resource|variable|output|locals|data|module)\b/m.test(stripped)) {
    push("error", "No Terraform block found (expected terraform, provider, resource, variable or output).");
  }
  if (/^\s*resource\s+"[^"]+"\s+"[^"]+"\s*\{\s*\}\s*$/m.test(stripped)) {
    push("warning", "A resource block is empty.");
  }
  for (const m of stripped.matchAll(/resource\s+"azurerm_role_assignment"\s+"([^"]+)"\s*\{([^}]*)\}/g)) {
    const blk = m[2] ?? "";
    if (!/principal_id\s*=/.test(blk)) push("error", `Role assignment ${m[1]} has no principal_id (the identity's object ID).`);
    if (/principal_id\s*=.*\.(client_id|application_id)\b/.test(blk)) push("error", `Role assignment ${m[1]} uses a client ID; principal_id must be an object ID.`);
    if (!/role_definition_(name|id)\s*=/.test(blk)) push("error", `Role assignment ${m[1]} has no role.`);
    if (/identity\[0\]\.principal_id/.test(blk) && !/skip_service_principal_aad_check\s*=\s*true/.test(blk)) {
      push("warning", `Role assignment ${m[1]} targets a new managed identity without skip_service_principal_aad_check — it may fail while the identity replicates.`);
    }
  }
}

function checkJson(file: DeployFileInput, push: (level: ValidationIssue["level"], message: string) => void) {
  let parsed: unknown;
  try {
    parsed = JSON.parse(file.content);
  } catch (err) {
    push("error", `Not valid JSON: ${err instanceof Error ? err.message : "parse failed"}.`);
    return;
  }
  const isArm = /azuredeploy|arm|template/i.test(file.filename);
  if (!isArm || typeof parsed !== "object" || parsed === null) return;
  const t = parsed as Record<string, unknown>;
  if (!t["$schema"]) push("error", "ARM template has no $schema.");
  if (!t["contentVersion"]) push("warning", "ARM template has no contentVersion.");
  const resources = t["resources"];
  if (!Array.isArray(resources) || resources.length === 0) {
    push("error", "ARM template has no resources to create.");
    return;
  }
  const seen = new Set<string>();
  resources.forEach((r, i) => {
    const res = (r ?? {}) as Record<string, unknown>;
    if (!res["type"]) push("error", `ARM resource ${i + 1} has no type.`);
    if (!res["apiVersion"]) push("error", `ARM resource ${i + 1} (${String(res["type"] ?? "?")}) has no apiVersion.`);
    const key = `${String(res["type"] ?? "")}/${String(res["name"] ?? "")}`;
    if (res["name"] && seen.has(key)) push("error", `Two ARM resources share the name ${key}.`);
    seen.add(key);
    if (/roleAssignments$/i.test(String(res["type"] ?? ""))) {
      const props = (res["properties"] ?? {}) as Record<string, unknown>;
      const nm = String(res["name"] ?? "");
      if (!/guid\(|[0-9a-f]{8}-[0-9a-f]{4}-/i.test(nm)) push("error", `Role assignment ${i + 1} needs a GUID name (use guid(scope, principal, role)).`);
      if (!props["principalId"]) push("error", `Role assignment ${i + 1} has no principalId (the identity's object ID).`);
      if (!props["principalType"]) push("warning", `Role assignment ${i + 1} has no principalType — new identities may fail with PrincipalNotFound.`);
      if (!/roleDefinitions/i.test(String(props["roleDefinitionId"] ?? ""))) push("error", `Role assignment ${i + 1} has no roleDefinitionId.`);
      if (/appId|clientId/i.test(String(props["principalId"] ?? ""))) push("error", `Role assignment ${i + 1} uses a client/app ID; principalId must be an object ID.`);
    }
  });
}

function checkYaml(file: DeployFileInput, push: (level: ValidationIssue["level"], message: string) => void) {
  const lines = file.content.split("\n");
  const topLevel = new Set<string>();
  lines.forEach((line, i) => {
    if (/^\s*$/.test(line) || /^\s*#/.test(line)) return;
    if (/^\s*\t/.test(line) || /^ *\t/.test(line)) push("error", `Line ${i + 1} is indented with a tab — YAML forbids tabs.`);
    const indent = line.match(/^ */)?.[0].length ?? 0;
    if (indent % 2 !== 0) push("warning", `Line ${i + 1} has an odd indent (${indent} spaces).`);
    if (indent === 0) {
      const key = line.match(/^([A-Za-z0-9_.-]+):/)?.[1];
      if (key) {
        if (topLevel.has(key)) push("error", `Duplicate top-level key "${key}".`);
        topLevel.add(key);
      }
    }
  });
  if (topLevel.size === 0) push("error", "No top-level keys found — the file is not usable YAML.");
  if (/\.github\/workflows\//.test(file.filename)) {
    if (!topLevel.has("jobs")) push("error", "GitHub Actions workflow has no jobs.");
    if (!topLevel.has("on")) push("error", "GitHub Actions workflow has no trigger (on:).");
  }
}

export function validateDeployFiles(files: DeployFileInput[]): ValidationReport {
  const issues: ValidationIssue[] = [];
  const add = (file: string) => (level: ValidationIssue["level"], message: string) =>
    issues.push({ file, level, message });

  if (files.length === 0) {
    return { ok: false, checked: 0, issues: [{ file: "(package)", level: "error", message: "No deployment files were generated." }] };
  }

  for (const file of files) {
    const push = add(file.filename);
    if (!file.content.trim()) {
      push("error", "File is empty.");
      continue;
    }
    // GitHub Actions legitimately uses ${{ secrets.X }} placeholders.
    if (!file.filename.startsWith(".github/") && PLACEHOLDER.test(file.content)) {
      push("error", "Contains an unfilled placeholder — the real value was never substituted.");
    }
    if (file.filename.endsWith(".tf")) checkTerraform(file, push);
    else if (file.filename.endsWith(".json")) checkJson(file, push);
    else if (/\.ya?ml$/.test(file.filename)) checkYaml(file, push);
    else if (file.filename.endsWith(".sh") && !/^#!/.test(file.content)) push("warning", "Shell script has no shebang line.");
  }

  return { ok: !issues.some((i) => i.level === "error"), checked: files.length, issues };
}

/** One-line summary suitable for a log entry or a toast. */
export function validationSummary(report: ValidationReport) {
  const errors = report.issues.filter((i) => i.level === "error").length;
  const warnings = report.issues.length - errors;
  if (report.ok && warnings === 0) return `Validated ${report.checked} file(s): no problems found.`;
  if (report.ok) return `Validated ${report.checked} file(s): ${warnings} warning(s).`;
  return `Validation failed on ${errors} problem(s) across ${report.checked} file(s).`;
}
