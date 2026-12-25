// A subset of Material Icon Theme (MIT, see src/assets/file-icons/LICENSE).
import { useStore } from "zustand";
import { fileTypeField } from "../../state/fileTypes";
import { themeStore } from "../appearance";
import { LEFT_TAB } from "../../widgets/leftTabs";

const ASSETS = import.meta.glob<string>("../../assets/file-icons/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** Icon name → asset URL. `<name>_light` is the variant of `<name>` for the light theme. */
export const ICONS: ReadonlyMap<string, string> = new Map(
  Object.entries(ASSETS).map(([file, url]) => [file.replace(/^.*\/(.*)\.svg$/, "$1"), url]),
);

/** For the Material icons whose shape is near-white, recoloured for a light background. */
const LIGHT_SUFFIX = "_light";

/** A component showing icons re-renders on a theme switch only through `useIconTheme`. */
function asset(name: string): string | undefined {
  if (typeof document !== "undefined" && document.documentElement.dataset.theme === "light") {
    const light = ICONS.get(name + LIGHT_SUFFIX);
    if (light) return light;
  }
  return ICONS.get(name);
}

export function useIconTheme(): void {
  useStore(themeStore, (s) => s.theme);
  useStore(themeStore, (s) => s.colours);
}

/** Lower case. */
export const BY_NAME: Readonly<Record<string, string>> = {
  "package.json": "nodejs",
  "package-lock.json": "npm",
  ".npmrc": "npm",
  "cargo.toml": "rust",
  "cargo.lock": "lock",
  dockerfile: "docker",
  "docker-compose.yml": "docker",
  "docker-compose.yaml": "docker",
  "compose.yaml": "docker",
  ".dockerignore": "docker",
  ".gitignore": "git",
  ".gitattributes": "git",
  ".gitmodules": "git",
  makefile: "makefile",
  "readme.md": "readme",
  readme: "readme",
  license: "license",
  "license.md": "license",
  "license.txt": "license",
  "changelog.md": "changelog",
  "tsconfig.json": "tsconfig",
  ".editorconfig": "editorconfig",
  ".prettierrc": "prettier",
  ".prettierignore": "prettier",
  "eslint.config.js": "eslint",
  ".eslintrc": "eslint",
  "yarn.lock": "yarn",
  "pnpm-lock.yaml": "pnpm",
  "bun.lockb": "bun",
  "bun.lock": "bun",
  ".env": "tune",
  "flake.nix": "nix",
  "cmakelists.txt": "cmake",
  "build.gradle": "gradle",
  "pom.xml": "maven",
  "deno.json": "deno",
};

/** For config files with varying extensions (`vite.config.ts`, `.env.local`). */
const BY_PREFIX: readonly [string, string][] = [
  ["vite.config.", "vite"],
  ["vitest.config.", "vitest"],
  ["jest.config.", "jest"],
  ["webpack.config.", "webpack"],
  ["babel.config.", "babel"],
  ["astro.config.", "astro"],
  ["next.config.", "next"],
  ["tsconfig.", "tsconfig"],
  [".env.", "tune"],
  [".prettierrc.", "prettier"],
  [".eslintrc.", "eslint"],
];

/** Lower case, without the leading dot; longer ones win (`test.ts` before `ts`). */
export const BY_EXTENSION: Readonly<Record<string, string>> = {
  ...fileTypeField("icon"),
  "test.ts": "test-ts",
  "spec.ts": "test-ts",
  "test.tsx": "test-jsx",
  "spec.tsx": "test-jsx",
  "test.js": "test-js",
  "spec.js": "test-js",
  "test.jsx": "test-jsx",
  "d.ts": "typescript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "react_ts",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "react",
  rs: "rust",
  py: "python",
  go: "go",
  java: "java",
  c: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  h: "h",
  hpp: "hpp",
  cs: "csharp",
  rb: "ruby",
  php: "php",
  html: "html",
  htm: "html",
  scss: "sass",
  sass: "sass",
  less: "less",
  xml: "xml",
  md: "markdown",
  markdown: "markdown",
  sh: "console",
  bash: "console",
  zsh: "console",
  fish: "console",
  ps1: "powershell",
  lock: "lock",
  png: "image",
  jpg: "image",
  jpeg: "image",
  gif: "image",
  webp: "image",
  bmp: "image",
  ico: "image",
  svg: "svg",
  pdf: "pdf",
  zip: "zip",
  tar: "zip",
  gz: "zip",
  tgz: "zip",
  xz: "zip",
  bz2: "zip",
  zst: "zip",
  "7z": "zip",
  rar: "zip",
  log: "log",
  sql: "database",
  db: "database",
  sqlite: "database",
  ini: "settings",
  conf: "settings",
  cfg: "settings",
  pem: "certificate",
  crt: "certificate",
  cer: "certificate",
  key: "key",
  txt: "document",
  lua: "lua",
  kt: "kotlin",
  kts: "kotlin",
  swift: "swift",
  dart: "dart",
  vue: "vue",
  svelte: "svelte",
  nix: "nix",
  ttf: "font",
  otf: "font",
  woff: "font",
  woff2: "font",
  mp3: "audio",
  wav: "audio",
  flac: "audio",
  ogg: "audio",
  mp4: "video",
  mkv: "video",
  webm: "video",
  mov: "video",
  graphql: "graphql",
  gql: "graphql",
  proto: "proto",
  tf: "terraform",
  cmake: "cmake",
};

export function iconName(name: string, kind: "dir" | "file" | "other", open = false): string {
  if (kind === "dir") return open ? "folder-open" : "folder";
  const lower = name.toLowerCase();
  // Own properties only: "constructor" or "__proto__" are file names, not map keys.
  if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower]!;
  const prefixed = BY_PREFIX.find(([prefix]) => lower.startsWith(prefix));
  if (prefixed) return prefixed[1];
  // "a.test.ts" tries "test.ts", then "ts". A leading dot is no extension (".env").
  const parts = lower.split(".");
  for (let i = parts[0] === "" ? 2 : 1; i < parts.length; i++) {
    const ext = parts.slice(i).join(".");
    if (Object.hasOwn(BY_EXTENSION, ext)) return BY_EXTENSION[ext]!;
  }
  return "file";
}

export function iconFor(name: string, kind: "dir" | "file" | "other", open = false): string {
  return asset(iconName(name, kind, open)) ?? ICONS.get("file")!;
}

/** The plain file icon when there is none. */
export function iconNamed(name: string): string {
  return asset(name) ?? ICONS.get("file")!;
}

/**
 * The tab icons below are data URIs, where `var()` does not work, so their colours are read from
 * theme.css at runtime. Remembered per palette, so an icon drawn after a switch has the new
 * colours.
 */
const tokens = new Map<string, string>();
function token(name: string): string {
  if (typeof document === "undefined") return "";
  const { theme = "dark", palette = theme } = document.documentElement.dataset;
  const key = `${theme} ${palette} ${name}`;
  let value = tokens.get(key);
  if (value === undefined) {
    value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    if (value) tokens.set(key, value);
  }
  return value;
}

const svgUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

export function jiraIcon(): string {
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 1l7 7-7 7-7-7z" fill="${token("--icon-jira")}"/><path d="M8 5l3 3-3 3-3-3z" fill="${token("--icon-jira-mark")}" opacity=".85"/></svg>`,
  );
}

export function decisionIcon(): string {
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="none" stroke="${token("--icon-decision")}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="${LEFT_TAB.decisions.icon}"/></g></svg>`,
  );
}

export function taskIcon(): string {
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="none" stroke="${token("--icon-task")}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="2.5" width="11" height="11" rx="2"/><path d="M5.5 8.25l1.75 1.75 3.5-4"/></g></svg>`,
  );
}

/** Drawn here: not GitHub's logo. */
export function pullRequestIcon(): string {
  return svgUrl(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="none" stroke="${token("--icon-pull-request")}" stroke-width="1.5" stroke-linecap="round"><circle cx="4" cy="3.5" r="1.75"/><circle cx="4" cy="12.5" r="1.75"/><circle cx="12" cy="12.5" r="1.75"/><path d="M4 5.25v5.5M12 10.75V6.5a2 2 0 0 0-2-2H7.5M9 3L7.5 4.5 9 6"/></g></svg>`,
  );
}
