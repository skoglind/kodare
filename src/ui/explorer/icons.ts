// File-type icons (REQ-EXP-09, AC-M3-33, D-036): a bundled subset of Material Icon Theme (MIT, see
// src/assets/file-icons/LICENSE). Resolution: exact file name, then the longest matching extension, then a generic
// icon. Every icon is a local asset; nothing is fetched.
const ASSETS = import.meta.glob<string>("../../assets/file-icons/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** Icon name → asset URL. */
export const ICONS: ReadonlyMap<string, string> = new Map(
  Object.entries(ASSETS).map(([file, url]) => [file.replace(/^.*\/(.*)\.svg$/, "$1"), url]),
);

/** Exact file names (lower case). */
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

/** Name prefixes for config files with varying extensions (`vite.config.ts`, `.env.local`). */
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

/** Extensions (lower case, without the leading dot); longer ones win (`test.ts` before `ts`). */
export const BY_EXTENSION: Readonly<Record<string, string>> = {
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
  css: "css",
  scss: "sass",
  sass: "sass",
  less: "less",
  json: "json",
  jsonc: "json",
  json5: "json",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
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
  csv: "table",
  tsv: "table",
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

/** The icon name for an entry. */
export function iconName(name: string, kind: "dir" | "file" | "other", open = false): string {
  if (kind === "dir") return open ? "folder-open" : "folder";
  const lower = name.toLowerCase();
  // Own properties only: "constructor" or "__proto__" are file names, not map keys (F-T-M3-05-10).
  if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower]!;
  const prefixed = BY_PREFIX.find(([prefix]) => lower.startsWith(prefix));
  if (prefixed) return prefixed[1];
  // Extensions from the longest: "a.test.ts" tries "test.ts", then "ts". A leading dot is no extension (".env").
  const parts = lower.split(".");
  for (let i = parts[0] === "" ? 2 : 1; i < parts.length; i++) {
    const ext = parts.slice(i).join(".");
    if (Object.hasOwn(BY_EXTENSION, ext)) return BY_EXTENSION[ext]!;
  }
  return "file";
}

/** The bundled asset URL for an entry's icon. */
export function iconFor(name: string, kind: "dir" | "file" | "other", open = false): string {
  return ICONS.get(iconName(name, kind, open)) ?? ICONS.get("file")!;
}

/** A bundled icon by its name ("settings", "console", …); the plain file icon when there is none. */
export function iconNamed(name: string): string {
  return ICONS.get(name) ?? ICONS.get("file")!;
}

/** The Jira mark for Jira tabs (F14-17): a blue diamond, drawn here (no bundled icon). */
export const JIRA_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><path d="M8 1l7 7-7 7-7-7z" fill="#2684ff"/><path d="M8 5l3 3-3 3-3-3z" fill="#fff" opacity=".85"/></svg>',
)}`;

/** A fork in the road for decision tabs (T-M7-01), drawn here in the theme's warning amber. */
export const DECISION_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="none" stroke="#f4b740" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 15V9.5L3.5 5M8 9.5L12.5 5"/><path d="M3 8V4.5h3.5M13 8V4.5H9.5"/></g></svg>',
)}`;

/** A pull request for GitHub pull-request tabs (T-CHG-13): two commits and a merge arrow, drawn here (not GitHub's
 * logo). */
export const PULL_REQUEST_ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><g fill="none" stroke="#3fb950" stroke-width="1.5" stroke-linecap="round"><circle cx="4" cy="3.5" r="1.75"/><circle cx="4" cy="12.5" r="1.75"/><circle cx="12" cy="12.5" r="1.75"/><path d="M4 5.25v5.5M12 10.75V6.5a2 2 0 0 0-2-2H7.5M9 3L7.5 4.5 9 6"/></g></svg>',
)}`;
