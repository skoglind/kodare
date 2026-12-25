import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export const root = join(import.meta.dirname, "..", "..");
export const read = (p: string) => readFileSync(join(root, p), "utf8");

/** The files below `dir` whose path matches, from the repository's root and with `/`. */
export const walk = (dir: string, wanted: RegExp): string[] =>
  readdirSync(join(root, dir), { recursive: true, encoding: "utf8" })
    .map((f) => `${dir}/${f.replaceAll("\\", "/")}`)
    .filter((f) => wanted.test(f));

export const rustFiles = () => [
  ...walk("src-tauri/src", /\.rs$/),
  ...walk("src-tauri/crates", /\.rs$/),
];

/** What of src/ is shipped. */
export const sources = (wanted = /\.tsx?$/) =>
  walk("src", wanted).filter((f) => !/\.(test|testkit)\.|^src\/test\//.test(f));

/** Without its comments and its test module. */
export function shipped(code: string): string {
  return code
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(
      /^#\[cfg\((?:all\()?test\b.*\)\]\n(?:#\[.*\n)*(?:pub\(crate\) )?mod \w+ \{\n[^]*?^\}/gm,
      "",
    );
}

export interface Step {
  uses?: string;
  run?: string;
  name?: string;
  id?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  "working-directory"?: string;
}
export interface Job {
  "runs-on": string;
  uses?: string;
  if?: string;
  needs?: string | string[];
  environment?: string;
  permissions?: Record<string, string>;
  secrets?: string;
  with?: Record<string, string>;
  container?: { image: string };
  concurrency?: { group: string; "cancel-in-progress": boolean };
  "continue-on-error"?: string | boolean;
  strategy?: {
    matrix: { include?: { runner: string; arch: string }[]; runner?: string[]; arch?: string };
  };
  steps: Step[];
}
export interface Workflow {
  on: Record<string, unknown>;
  env: Record<string, string>;
  permissions: Record<string, string>;
  jobs: Record<string, Job>;
}

/** Of .github/workflows. A job that calls another workflow gets an empty list of steps. */
export function workflow(file: string): Workflow {
  const found = parse(read(`.github/workflows/${file}`)) as Workflow;
  for (const job of Object.values(found.jobs)) job.steps ??= [];
  return found;
}
/** What its steps run. */
export const runsOf = (job: Job) => job.steps.map((s) => s.run ?? "").join("\n");

export const tauriConf = JSON.parse(read("src-tauri/tauri.conf.json"));

export const security = tauriConf.app.security;

/** Without comments, so commented-out entries are not counted. */
export const rust = (p: string) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
const listed = (block: string | undefined, item: RegExp) =>
  [...(block ?? "").matchAll(item)].map((m) => m[1]!);

/** Those in `generate_handler!` (src-tauri/src/lib.rs). */
export const APP_COMMANDS = listed(
  /generate_handler!\[([\s\S]*?)\]/.exec(rust("src-tauri/src/lib.rs"))?.[1],
  /(\w+)\s*(?:,|$)/g,
);
