/** Minimal 5-field cron parser (minute hour dom month dow), UTC, supporting * , - and /. */
function parseField(field: string, min: number, max: number): number[] {
  const out = new Set<number>();
  for (const part of field.split(",")) {
    const [rangePart, stepPart] = part.split("/");
    const step = stepPart ? parseInt(stepPart, 10) : 1;
    if (!step || step < 1) throw new Error(`Invalid cron step in "${field}"`);
    let start = min;
    let end = max;
    if (rangePart && rangePart !== "*") {
      if (rangePart.includes("-")) {
        const [a, b] = rangePart.split("-");
        start = parseInt(a!, 10);
        end = parseInt(b!, 10);
      } else {
        start = parseInt(rangePart, 10);
        end = stepPart ? max : start;
      }
    }
    if (Number.isNaN(start) || Number.isNaN(end)) throw new Error(`Invalid cron field "${field}"`);
    for (let v = start; v <= end; v += step) {
      if (v < min || v > max) throw new Error(`Cron value ${v} out of range in "${field}"`);
      out.add(v);
    }
  }
  return [...out].sort((a, b) => a - b);
}

export function isValidCron(expr: string) {
  try {
    nextCronDate(expr, new Date());
    return true;
  } catch {
    return false;
  }
}

export function nextCronDate(expr: string, from: Date = new Date()): Date {
  const fields = expr.trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("Cron must have 5 fields: minute hour day-of-month month day-of-week");
  const minutes = parseField(fields[0]!, 0, 59);
  const hours = parseField(fields[1]!, 0, 23);
  const doms = parseField(fields[2]!, 1, 31);
  const months = parseField(fields[3]!, 1, 12);
  const dows = parseField(fields[4]!, 0, 6);
  const domRestricted = fields[2] !== "*";
  const dowRestricted = fields[4] !== "*";

  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), from.getUTCHours(), from.getUTCMinutes()));
  d.setUTCMinutes(d.getUTCMinutes() + 1, 0, 0);

  for (let i = 0; i < 366 * 24 * 60; i++) {
    const month = d.getUTCMonth() + 1;
    const dom = d.getUTCDate();
    const dow = d.getUTCDay();
    const dayOk = domRestricted && dowRestricted
      ? doms.includes(dom) || dows.includes(dow)
      : (!domRestricted || doms.includes(dom)) && (!dowRestricted || dows.includes(dow));
    if (months.includes(month) && dayOk && hours.includes(d.getUTCHours()) && minutes.includes(d.getUTCMinutes())) {
      return d;
    }
    d.setUTCMinutes(d.getUTCMinutes() + 1);
  }
  throw new Error("No cron occurrence found within a year");
}

export function describeCron(expr: string) {
  const presets: Record<string, string> = {
    "0 * * * *": "Hourly, on the hour (UTC)",
    "*/15 * * * *": "Every 15 minutes",
    "0 2 * * *": "Daily at 02:00 UTC",
    "0 6 * * 1": "Weekly, Mondays at 06:00 UTC",
    "0 0 1 * *": "Monthly, 1st at 00:00 UTC",
  };
  return presets[expr.trim()] ?? `Cron: ${expr} (UTC)`;
}
