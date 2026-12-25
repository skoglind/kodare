// A field left out is a difference on purpose.
import type { LanguageKey } from "./languages";

type TreeFormat = "json" | "jsonc" | "jsonl" | "yaml" | "toml" | "css";

interface FileType {
  language: LanguageKey | "";
  icon: string;
  tree?: TreeFormat;
}

const json: FileType = { language: "json", icon: "json", tree: "json" };
const jsonl: FileType = { language: "json", icon: "json", tree: "jsonl" };
const yaml: FileType = { language: "yaml", icon: "yaml", tree: "yaml" };

/** Lower-case extension, without the dot. */
const FILE_TYPES: Readonly<Record<string, FileType>> = {
  json,
  geojson: json,
  webmanifest: json,
  jsonc: { language: "jsonc", icon: "json", tree: "jsonc" },
  // No Tree view: JSON5's unquoted keys and single quotes would not parse as JSONC.
  json5: { language: "jsonc", icon: "json" },
  jsonl,
  ndjson: jsonl,
  yaml,
  yml: yaml,
  toml: { language: "toml", icon: "toml", tree: "toml" },
  css: { language: "css", icon: "css", tree: "css" },
  csv: { language: "", icon: "table" },
  tsv: { language: "", icon: "table" },
  tab: { language: "", icon: "table" },
  env: { language: "properties", icon: "tune" },
};

const rows = Object.entries(FILE_TYPES);
export const fileTypeField = (field: "language" | "icon"): Record<string, string> =>
  Object.fromEntries(rows.filter(([, t]) => t[field]).map(([ext, t]) => [ext, t[field]]));

const extOf = (name: string): string => name.slice(name.lastIndexOf(".") + 1).toLowerCase();

export function treeFormatOf(name: string): TreeFormat | null {
  if (!name.includes(".")) return null;
  const ext = extOf(name);
  return (Object.hasOwn(FILE_TYPES, ext) ? FILE_TYPES[ext]!.tree : undefined) ?? null;
}
