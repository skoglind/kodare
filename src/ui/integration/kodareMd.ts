// KODARE.md's Kodare section (M8, REQ-INT-01 / -02, AC-M8-03; TASK-000069, D-315): the canonical template
// (`src-tauri/templates/kodare-md.md`, general instructions only — H6) rendered with the project's AI-workspace folder
// and two tables built from the code's own definitions, so they cannot drift: the default keyboard shortcuts
// (`DEFAULT_SHORTCUTS`, not the user's overrides — the file is the project's, shared between machines; the table of
// the platform Kodare runs on, so on macOS its Cmd keys as macOS writes them, "⇧⌘N", TASK-000122) and the file
// types with their views (`FILE_KINDS`, checked against `modesOfName` by the tests). The section is a managed block
// (`managed::block`, ADR-0008) named `kodare-md`, at the top of the file; the rest of the file is the user's.
import TEMPLATE from "../../../src-tauri/templates/kodare-md.md?raw";
import type { DocMode } from "../../state/documents";
import { DEFAULT_SHORTCUTS, SHORTCUT_IDS, SHORTCUT_NAMES, shortcutLabel } from "../shortcuts";

/** The managed block's name in KODARE.md. */
export const KODARE_MD_BLOCK = "kodare-md";
/** The template's version: raise it with every change of the template's text (the block then offers an update). */
export const KODARE_MD_VERSION = 2;

/** A file type and its views as KODARE.md describes them; `samples` are checked against `modesOfName`. */
export interface FileKind {
  kind: string;
  samples: readonly string[];
  modes: readonly DocMode[];
  views: string;
}

export const FILE_KINDS: readonly FileKind[] = [
  {
    kind: "Markdown",
    samples: ["README.md", "notes.markdown"],
    modes: ["preview", "edit", "diff"],
    views: "Preview (GitHub-flavoured, Mermaid diagrams; editable), Edit, Diff",
  },
  {
    kind: "HTML",
    samples: ["index.html", "page.htm"],
    modes: ["rendered", "edit", "diff"],
    views: "Rendered page (scripts run only in a trusted project), Edit, Diff",
  },
  {
    kind: "SVG",
    samples: ["logo.svg"],
    modes: ["image", "edit", "diff"],
    views: "Image, Edit, Diff",
  },
  {
    kind: "Images and PDF",
    samples: ["a.png", "a.jpg", "a.gif", "a.webp", "a.pdf"],
    modes: ["image"],
    views: "Image or pages (zoom; PDF text can be selected), read-only",
  },
  {
    kind: "CSV, TSV",
    samples: ["data.csv", "data.tsv"],
    modes: ["table", "edit", "diff"],
    views: "Table, Edit, Diff",
  },
  {
    kind: "Settings files (`.env`, `.ini`, `.conf`, `.cfg`, `.properties`, `.editorconfig`)",
    samples: [
      ".env",
      ".env.local",
      "php.ini",
      "nginx.conf",
      "setup.cfg",
      "app.properties",
      ".editorconfig",
    ],
    modes: ["settings", "edit", "diff"],
    views: "Settings form (secrets masked), Edit, Diff",
  },
  {
    kind: "JSON, YAML, TOML, CSS",
    samples: ["package.json", "a.jsonl", "ci.yml", "a.yaml", "Cargo.toml", "style.css"],
    modes: ["tree", "edit", "diff"],
    views: "Tree, Edit, Diff",
  },
  {
    kind: "Other text and source code",
    samples: ["main.rs", "app.ts", "notes.txt", "Makefile"],
    modes: ["view", "edit", "diff"],
    views: "View (syntax highlighting; log files with colours), Edit, Diff",
  },
];

/** A Markdown table cell: `|` escaped, one line. */
const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");

const table = (head: [string, string], rows: [string, string][]): string =>
  [
    `| ${head[0]} | ${head[1]} |`,
    "| --- | --- |",
    ...rows.map(([a, b]) => `| ${cell(a)} | ${cell(b)} |`),
  ].join("\n");

/** The default shortcuts as a table: what each does and its keys (off ones left out). */
export function shortcutsTable(): string {
  const rows = SHORTCUT_IDS.filter((id) => DEFAULT_SHORTCUTS[id] !== "").map(
    (id): [string, string] => [
      id === "selectProject" ? "Project tab 1 … 9" : SHORTCUT_NAMES[id],
      shortcutLabel(id, DEFAULT_SHORTCUTS),
    ],
  );
  return table(["Action", "Keys"], rows);
}

export function fileKindsTable(): string {
  return table(
    ["Files", "Views"],
    FILE_KINDS.map((k) => [k.kind, k.views]),
  );
}

/**
 * The Kodare section's body for a project whose AI workspace is `aiws` (as seen from the project root: relative, or
 * absolute outside it); `layout`: the Kodare layout (`.kodare/` is the AI workspace and KODARE.md is in it,
 * TASK-000080). Lines end with `\n`; the managed block adds its markers.
 */
export function renderKodareMd(aiws: string, layout = false): string {
  const values: Record<string, string> = {
    version: String(KODARE_MD_VERSION),
    aiws: aiws.replace(/\/+$/, "") || "workspace",
    shortcuts: shortcutsTable(),
    file_kinds: fileKindsTable(),
  };
  // `{{#layout}}…{{/layout}}` is kept in the Kodare layout (TASK-000080), `{{^layout}}…{{/layout}}` outside it.
  const sections = TEMPLATE.replace(
    /\{\{([#^])layout\}\}([\s\S]*?)\{\{\/layout\}\}/g,
    (_whole, kind: string, body: string) => ((kind === "#") === layout ? body : ""),
  );
  const out = sections.replace(/\{\{([a-z_]+)\}\}/g, (whole, key: string) =>
    Object.hasOwn(values, key) ? values[key]! : whole,
  );
  return out.endsWith("\n") ? out : `${out}\n`;
}
