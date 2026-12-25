// First to last: the project's `.editorconfig`, what the file already uses, the language's usual
// indentation.
import { indentUnit } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import type { EditorConfig } from "../../ipc/types";
import type { LanguageKey } from "../../state/languages";

export const TAB_WIDTH_DEFAULT = 4;

export interface Indentation {
  kind: "tabs" | "spaces";
  /** Spaces per level (for tabs: the tab width). */
  width: number;
  /** Found in the file; false: the language's default. */
  detected: boolean;
  editorConfig?: boolean;
}

/** Only the start of a large file is looked at. */
const SAMPLE_CHARS = 64 * 1024;
/** Fewer indented lines than this: the language's default. */
const MIN_INDENTED = 2;

const FOUR: ReadonlySet<LanguageKey> = new Set<LanguageKey>([
  "python",
  "rust",
  "java",
  "c",
  "cpp",
  "csharp",
  "kotlin",
  "swift",
  "powershell",
  "perl",
  "groovy",
  "sql",
  "nginx",
  "properties",
  "dockerfile",
  "shell",
]);

/** A Makefile's recipes need tabs. */
const isMakefile = (name: string) => /^(gnu)?makefile$|\.mk$/i.test(name.split("/").pop() ?? "");

function defaultIndentation(
  name: string,
  language: LanguageKey | null,
  tabWidth = TAB_WIDTH_DEFAULT,
): Indentation {
  if (isMakefile(name)) return { kind: "tabs", width: tabWidth, detected: false };
  if (language === "go") return { kind: "tabs", width: tabWidth, detected: false };
  const width = language === null || FOUR.has(language) ? 4 : 2;
  return { kind: "spaces", width, detected: false };
}

/**
 * Tabs when more indented lines start with a tab than with spaces, otherwise the most common step
 * between neighbouring lines (2 for a file indented by 2 even where it goes 4 deep). Block comment
 * continuations (` * …`) are skipped.
 */
export function detectIndentation(
  text: string,
  name: string,
  language: LanguageKey | null,
  tabWidth = TAB_WIDTH_DEFAULT,
): Indentation {
  const sample = text.length > SAMPLE_CHARS ? text.slice(0, SAMPLE_CHARS) : text;
  let tabs = 0;
  let spaces = 0;
  const steps = new Map<number, number>();
  let previous = 0;
  for (const line of sample.split(/\r\n?|\n/)) {
    const lead = /^[ \t]*/.exec(line)![0];
    if (lead.length === line.length) continue; // blank
    if (lead === "") {
      previous = 0;
      continue;
    }
    if (lead[0] === "\t") {
      tabs++;
      continue;
    }
    if (lead.includes("\t") || line[lead.length] === "*") continue;
    spaces++;
    const step = Math.abs(lead.length - previous);
    if (step > 0 && step <= 8) steps.set(step, (steps.get(step) ?? 0) + 1);
    previous = lead.length;
  }
  if (tabs + spaces < MIN_INDENTED) return defaultIndentation(name, language, tabWidth);
  if (tabs > spaces) return { kind: "tabs", width: tabWidth, detected: true };
  // A step of 1 (alignment) only when there is nothing else.
  let best = 0;
  let count = 0;
  for (const [step, n] of steps) {
    if (step === 1 && steps.size > 1) continue;
    if (n > count || (n === count && step < best)) {
      best = step;
      count = n;
    }
  }
  if (best === 0) return defaultIndentation(name, language, tabWidth);
  return { kind: "spaces", width: best, detected: true };
}

/** Only how Tab and Enter indent: the text's own indentation is never rewritten. */
export function withEditorConfig(
  found: Indentation,
  config: EditorConfig | null | undefined,
  tabWidth = TAB_WIDTH_DEFAULT,
): Indentation {
  if (!config || (config.indentStyle === undefined && config.indentSize === undefined))
    return found;
  const kind =
    config.indentStyle === "tab" ? "tabs" : config.indentStyle === "space" ? "spaces" : found.kind;
  const width =
    kind === "tabs"
      ? (config.tabWidth ?? config.indentSize ?? tabWidth)
      : (config.indentSize ?? (found.kind === "spaces" ? found.width : 4));
  return {
    kind,
    width,
    detected: found.detected,
    editorConfig: true,
  };
}

export const indentationLabel = (i: Indentation): string =>
  `${i.kind === "tabs" ? "Tabs" : "Spaces"}: ${i.width}`;

export const indentSourceLabel = (i: Indentation): string =>
  i.editorConfig ? " (.editorconfig)" : "";

export function indentationExtensions(i: Indentation, tabWidth = TAB_WIDTH_DEFAULT): Extension {
  return [
    indentUnit.of(i.kind === "tabs" ? "\t" : " ".repeat(i.width)),
    EditorState.tabSize.of(i.kind === "tabs" ? i.width : tabWidth),
  ];
}
