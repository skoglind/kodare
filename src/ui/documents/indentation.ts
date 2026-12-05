// How a document is indented (T-INV-61, DOC-02, D-197; TASK-000103, DEC-000049): Tab, Shift+Tab and Enter in Edit
// indent with, first to last:
//   1. the project's `.editorconfig` for the file (T-INV-77), where it sets `indent_style` / `indent_size`;
//   2. what the file already uses — tabs or a number of spaces, found in its first indented lines;
//   3. the indentation setting — the project's own (`documents.indentWith` / `documents.tabWidth` in its
//      `.kodare/config.json` or `settings.json`), else the global one — when it says tabs or spaces;
//   4. the language's usual indentation (the setting's "auto", the default). Makefiles get tabs whatever 3 says.
// The setting stands in for the language's default only, so existing files keep their own style. Tabs are shown
// `documents.tabWidth` columns wide (the project's, else the global), unless `.editorconfig` sets `tab_width`.
import { indentUnit } from "@codemirror/language";
import { EditorState, type Extension } from "@codemirror/state";
import type { EditorConfig, IndentWith } from "../../ipc/types";
import type { LanguageKey } from "./languages";
import { TAB_WIDTH_DEFAULT } from "./editorPrefs";

export { TAB_WIDTH_DEFAULT, TAB_WIDTH_MAX, TAB_WIDTH_MIN } from "./editorPrefs";

export interface Indentation {
  kind: "tabs" | "spaces";
  /** Spaces per level (for tabs: the tab width). */
  width: number;
  /** Found in the file; false: the language's default. */
  detected: boolean;
  /** Set by the project's `.editorconfig` (T-INV-77): it wins over the file and the language. */
  editorConfig?: boolean;
  /** Not found in the file but chosen in the settings (TASK-000103): the project's own, or the global setting. */
  setting?: "project" | "global";
}

/** The indentation setting a document follows where the file does not tell (TASK-000103): tabs or spaces (`auto`:
 * the language's usual indentation) and whose setting it is. */
export interface IndentSetting {
  indentWith: IndentWith;
  from: "project" | "global";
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

/** Makefiles need tabs. */
const isMakefile = (name: string) => /^(gnu)?makefile$|\.mk$/i.test(name.split("/").pop() ?? "");

/** The usual indentation of a language (plain text: 4 spaces), or what `setting` says (TASK-000103): tabs, or spaces
 * `tabWidth` per level. A Makefile gets tabs either way: its recipes need them. */
export function defaultIndentation(
  name: string,
  language: LanguageKey | null,
  tabWidth = TAB_WIDTH_DEFAULT,
  setting?: IndentSetting,
): Indentation {
  if (isMakefile(name)) return { kind: "tabs", width: tabWidth, detected: false };
  if (setting && setting.indentWith !== "auto")
    return setting.indentWith === "tabs"
      ? { kind: "tabs", width: tabWidth, detected: false, setting: setting.from }
      : { kind: "spaces", width: tabWidth, detected: false, setting: setting.from };
  if (language === "go") return { kind: "tabs", width: tabWidth, detected: false };
  const width = language === null || FOUR.has(language) ? 4 : 2;
  return { kind: "spaces", width, detected: false };
}

/**
 * The file's indentation: tabs when more indented lines start with a tab than with spaces, otherwise the most common
 * step between the indentation of neighbouring lines (2 for a file indented by 2 even where it goes 4 deep). Block
 * comment continuations (` * …`) and blank lines are skipped. Too few indented lines: `defaultIndentation` (with the
 * indentation `setting`, TASK-000103).
 */
export function detectIndentation(
  text: string,
  name: string,
  language: LanguageKey | null,
  tabWidth = TAB_WIDTH_DEFAULT,
  setting?: IndentSetting,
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
  if (tabs + spaces < MIN_INDENTED) return defaultIndentation(name, language, tabWidth, setting);
  if (tabs > spaces) return { kind: "tabs", width: tabWidth, detected: true };
  // The most common step; a step of 1 (alignment) only when there is nothing else.
  let best = 0;
  let count = 0;
  for (const [step, n] of steps) {
    if (step === 1 && steps.size > 1) continue;
    if (n > count || (n === count && step < best)) {
      best = step;
      count = n;
    }
  }
  if (best === 0) return defaultIndentation(name, language, tabWidth, setting);
  return { kind: "spaces", width: best, detected: true };
}

/**
 * `.editorconfig`'s indentation over `found` (T-INV-77, D-285): its `indent_style` and `indent_size` / `tab_width`
 * where it sets them, the file's (or the language's) for the rest. Only how Tab and Enter indent: the text's own
 * indentation is never rewritten.
 */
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
    ...(found.setting ? { setting: found.setting } : {}),
  };
}

/** "Spaces: 4", "Tabs: 4" — shown beside the mode buttons. */
export const indentationLabel = (i: Indentation): string =>
  `${i.kind === "tabs" ? "Tabs" : "Spaces"}: ${i.width}`;

/** Where the indentation comes from, after the label: " (.editorconfig)", " (project)" or " (global)" for a setting
 * (TASK-000103); nothing when found in the file or the language's usual one. */
export const indentSourceLabel = (i: Indentation): string =>
  i.editorConfig
    ? " (.editorconfig)"
    : i.detected || !i.setting
      ? ""
      : i.setting === "project"
        ? " (project)"
        : " (global)";

/** CodeMirror's indent unit and tab size for `i`. */
export function indentationExtensions(i: Indentation, tabWidth = TAB_WIDTH_DEFAULT): Extension {
  return [
    indentUnit.of(i.kind === "tabs" ? "\t" : " ".repeat(i.width)),
    EditorState.tabSize.of(i.kind === "tabs" ? i.width : tabWidth),
  ];
}

export const sameIndentation = (a: Indentation, b: Indentation): boolean =>
  a.kind === b.kind &&
  a.width === b.width &&
  a.detected === b.detected &&
  !!a.editorConfig === !!b.editorConfig &&
  a.setting === b.setting;
