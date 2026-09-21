/**
 * Cleans up Mermaid source before rendering. Model-written and hand-edited
 * diagrams often carry code fences, smart quotes, emojis or unquoted labels
 * containing (), {} or punctuation — all of which make Mermaid throw.
 */

const DIAGRAM_KEYWORDS = [
  "flowchart",
  "graph",
  "sequenceDiagram",
  "classDiagram",
  "stateDiagram",
  "stateDiagram-v2",
  "erDiagram",
  "journey",
  "gantt",
  "pie",
  "mindmap",
  "timeline",
  "quadrantChart",
  "gitGraph",
  "requirementDiagram",
  "sankey-beta",
  "block-beta",
  "xychart-beta",
  "C4Context",
];

/** true when the first meaningful line declares a diagram type. */
export function hasDiagramHeader(text: string): boolean {
  const first = text.split("\n").map((l) => l.trim()).find((l) => l.length > 0 && !l.startsWith("%%"));
  if (!first) return false;
  return DIAGRAM_KEYWORDS.some((k) => first === k || first.startsWith(`${k} `) || first.startsWith(`${k}\t`));
}

function stripFences(text: string): string {
  let out = text.trim();
  const fence = /^```+\s*([a-zA-Z]*)\s*\n([\s\S]*?)\n?```+\s*$/.exec(out);
  if (fence) out = fence[2] ?? out;
  // A stray leading "mermaid" line from a half-copied fence.
  out = out.replace(/^\s*mermaid\s*\n/, "");
  return out.trim();
}

/** Characters Mermaid's lexer chokes on inside labels or anywhere. */
function normalise(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .replace(/[\u200b-\u200f\u2028\u2029\ufeff]/g, "")
    .replace(/[\u2018\u2019\u201a\u201b]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    // emoji and other pictographs break the lexer
    .replace(/[\u{1f000}-\u{1ffff}\u{fe00}-\u{fe0f}\u{2600}-\u{27bf}]/gu, "")
    .replace(/[ \t]+$/gm, "");
}

const LABEL_SHAPES: Array<[string, string]> = [
  ["[[", "]]"],
  ["([", "])"],
  ["[(", ")]"],
  ["((", "))"],
  ["{{", "}}"],
  [">", "]"],
  ["[", "]"],
  ["(", ")"],
  ["{", "}"],
];

/** Characters that force a label to be quoted. */
function needsQuotes(label: string): boolean {
  return /[()[\]{}:;#&|<>%"']/.test(label) || /^\s*$/.test(label) === false && /[,]/.test(label);
}

/**
 * Wraps unquoted node labels in double quotes so punctuation is safe.
 * Works line by line and leaves already-quoted labels alone.
 */
export function quoteLabels(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const trimmed = line.trim();
      // Directives, styling and comments must not be touched.
      if (
        trimmed.startsWith("%%") ||
        /^(style|classDef|class|linkStyle|click|subgraph|end|direction|accTitle|accDescr)\b/.test(trimmed) ||
        !trimmed
      ) {
        return line;
      }
      let out = "";
      let i = 0;
      while (i < line.length) {
        const shape = LABEL_SHAPES.find(([open]) => line.startsWith(open, i));
        if (!shape) {
          out += line[i];
          i += 1;
          continue;
        }
        const [open, close] = shape;
        const end = line.indexOf(close, i + open.length);
        if (end === -1) {
          out += line[i];
          i += 1;
          continue;
        }
        const inner = line.slice(i + open.length, end);
        const bare = inner.trim();
        if (bare.startsWith('"') && bare.endsWith('"') && bare.length > 1) {
          out += open + inner + close;
        } else if (needsQuotes(inner)) {
          out += `${open}"${inner.replace(/"/g, "'")}"${close}`;
        } else {
          out += open + inner + close;
        }
        i = end + close.length;
      }
      return out;
    })
    .join("\n");
}

/** Full clean-up: fences off, characters normalised, labels quoted, header ensured. */
export function prepareMermaid(text: string): string {
  const cleaned = normalise(stripFences(text ?? ""));
  if (!cleaned) return "";
  const quoted = quoteLabels(cleaned);
  return hasDiagramHeader(quoted) ? quoted : `flowchart TD\n${quoted}`;
}
