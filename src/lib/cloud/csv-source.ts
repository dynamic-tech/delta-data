import { parse } from "csv-parse/browser/esm/sync";
import type { LoadInput } from "./types";

export function validateCloudCsv(input: Pick<LoadInput, "file" | "columns">, allowQuotedNewlines: boolean) {
  if (!/\.csv$/i.test(input.file.name)) throw new Error("This cloud deployment path requires a UTF-8 CSV file with a header row. Convert the source before deploying.");
  if (input.columns.length === 0) throw new Error("CSV deployment requires a profiled column schema.");
  const text = new TextDecoder("utf-8", { fatal: true }).decode(input.file.bytes);
  let hasHeader = false;
  parse(text, { bom: true, delimiter: ",", skip_empty_lines: true, on_record: (record: string[]) => {
    hasHeader = true;
    if (record.length !== input.columns.length) throw new Error(`CSV has ${record.length} fields but the deployment schema has ${input.columns.length}. Use comma-delimited CSV and profile every column in file order.`);
    if (!allowQuotedNewlines && record.some((field) => /[\r\n]/.test(field))) throw new Error("Athena OpenCSVSerde does not support embedded newlines in quoted fields. Remove them or convert the dataset to a supported format before deploying.");
    return null;
  } });
  if (!hasHeader) throw new Error("The CSV source is empty.");
}