import type { DeploySpec } from "@/lib/deploy/package";
import { athenaSqlForStep, qualified } from "@/lib/pipelines/sql";

function dailyOrWeekly(cron: string) {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5 || !/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1]) || parts[2] !== "*" || parts[3] !== "*" || !(parts[4] === "*" || /^[0-6](,[0-6])*$/.test(parts[4]))) throw new Error("Cloud schedules support a fixed UTC minute/hour, every day or a comma-separated list of weekdays (0=Sunday). Other cron expressions are not supported.");
  const minute = Number(parts[0]);
  const hour = Number(parts[1]);
  if (minute > 59 || hour > 23) throw new Error("Cloud schedule hour/minute is out of range.");
  return { minute, hour, days: parts[4] === "*" ? null : [...new Set(parts[4].split(",").map(Number))] };
}

export function awsSchedule(cron: string) {
  const { minute, hour, days } = dailyOrWeekly(cron);
  const weekdays = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];
  return `cron(${minute} ${hour} ${days ? "?" : "*"} * ${days ? days.map((day) => weekdays[day]).join(",") : "?"} *)`;
}

export function gcpSchedule(cron: string) {
  const { minute, hour, days } = dailyOrWeekly(cron);
  const weekdays = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
  return `every ${days ? days.map((day) => weekdays[day]).join(",") : "day"} ${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

export function awsPipelineDefinition(spec: DeploySpec, workgroup: string) {
  const queries = [...spec.steps.map((step) => ({ database: step.target.database, sql: athenaSqlForStep(step.sql) })), ...[spec.bronze, ...spec.steps.map((step) => step.target)].map((target) => ({ database: target.database, sql: `SELECT * FROM ${qualified("athena", target.database, target.table)} LIMIT 1` }))];
  return { StartAt: "Step0", TimeoutSeconds: 3600, States: Object.fromEntries(queries.map((query, index) => [`Step${index}`, { Type: "Task", Resource: "arn:aws:states:::athena:startQueryExecution.sync", TimeoutSeconds: 900, ResultPath: null, Parameters: { QueryString: query.sql, QueryExecutionContext: { Database: query.database }, WorkGroup: workgroup, ResultConfiguration: { OutputLocation: `s3://${spec.bucket}/athena-results/` } }, ...(index === queries.length - 1 ? { End: true } : { Next: `Step${index + 1}` }) }])) };
}

export function gcpPipelineSql(spec: DeploySpec) {
  const types: Record<string, string> = { string: "STRING", integer: "INT64", float: "FLOAT64", boolean: "BOOL", timestamp: "TIMESTAMP", date: "DATE" };
  const uri = `gs://${spec.bucket}/${spec.prefix.replace(/^\/+|\/+$/g, "")}/${spec.bronze.table}/${spec.sourceFile ?? "*"}`;
  const columns = spec.columns.map((column) => `\`${column.name.replace(/`/g, "")}\` ${types[column.type] ?? "STRING"}`).join(", ");
  return [`LOAD DATA OVERWRITE ${qualified("bigquery", spec.bronze.database, spec.bronze.table)} (${columns}) FROM FILES (format='CSV', uris=['${uri.replace(/'/g, "''")}'], skip_leading_rows=1, allow_quoted_newlines=true);`, ...spec.steps.map((step) => `${step.sql.trim().replace(/;+$/, "")};`)].join("\n\n");
}

export function gcpTransferBody(spec: DeploySpec) {
  if (!spec.scheduleCron) throw new Error("A scheduled pipeline requires a cron expression.");
  return { displayName: `Delta ${spec.bronze.database}.${spec.bronze.table}`, dataSourceId: "scheduled_query", schedule: gcpSchedule(spec.scheduleCron), disabled: false, params: { query: gcpPipelineSql(spec) } };
}

export function athenaCliRunner() {
  return `athena_query() {
  local query_id state
  query_id=$(aws athena start-query-execution --region "$REGION" --work-group "$WORKGROUP" --query-string "$1" --query-execution-context "Database=$2" --result-configuration "OutputLocation=s3://$BUCKET/athena-results/" --query QueryExecutionId --output text)
  for ((attempt=0; attempt<450; attempt++)); do
    state=$(aws athena get-query-execution --region "$REGION" --query-execution-id "$query_id" --query QueryExecution.Status.State --output text)
    case "$state" in
      SUCCEEDED) return 0 ;;
      FAILED|CANCELLED) aws athena get-query-execution --region "$REGION" --query-execution-id "$query_id" >&2; return 1 ;;
    esac
    sleep 2
  done
  aws athena stop-query-execution --region "$REGION" --query-execution-id "$query_id"
  echo "Athena query $query_id did not complete within 15 minutes" >&2
  return 1
}
`;
}