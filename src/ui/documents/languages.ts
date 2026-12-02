// Which syntax a document is highlighted as (REQ-DOC-08, AC-M3-23): by exact name, then extension. The editor maps
// the language key to a CodeMirror grammar (grammars.ts; the less common ones are loaded on first use, T-INV-62);
// anything else is plain text. Markdown fences name their language by an alias (`languageOfFence`).
export type LanguageKey =
  | "json"
  | "jsonc"
  | "yaml"
  | "toml"
  | "sql"
  | "javascript"
  | "typescript"
  | "jsx"
  | "tsx"
  | "rust"
  | "python"
  | "markdown"
  | "shell"
  | "html"
  | "css"
  | "scss"
  | "less"
  | "sass"
  | "xml"
  | "go"
  | "c"
  | "cpp"
  | "java"
  | "csharp"
  | "kotlin"
  | "scala"
  | "dart"
  | "ruby"
  | "dockerfile"
  | "diff"
  | "properties"
  | "lua"
  | "swift"
  | "powershell"
  | "perl"
  | "protobuf"
  | "cmake"
  | "nginx"
  | "groovy"
  | "r";

const BY_NAME: Record<string, LanguageKey> = {
  "cargo.lock": "toml",
  "poetry.lock": "toml",
  pipfile: "toml",
  "rust-toolchain": "toml",
  ".bashrc": "shell",
  ".bash_profile": "shell",
  ".bash_aliases": "shell",
  ".bash_logout": "shell",
  ".profile": "shell",
  ".zshrc": "shell",
  ".zprofile": "shell",
  ".zshenv": "shell",
  pkgbuild: "shell",
  // JSON files that commonly carry comments.
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
  ".eslintrc.json": "jsonc",
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  gemfile: "ruby",
  rakefile: "ruby",
  vagrantfile: "ruby",
  podfile: "ruby",
  brewfile: "ruby",
  guardfile: "ruby",
  "cmakelists.txt": "cmake",
  "nginx.conf": "nginx",
  jenkinsfile: "groovy",
  // INI-style configuration without an extension.
  ".editorconfig": "properties",
  ".gitconfig": "properties",
  ".gitmodules": "properties",
  ".npmrc": "properties",
  ".flake8": "properties",
  ".pylintrc": "properties",
};

const BY_EXTENSION: Record<string, LanguageKey> = {
  json: "json",
  jsonc: "jsonc",
  json5: "jsonc",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sql: "sql",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  rs: "rust",
  py: "python",
  pyi: "python",
  md: "markdown",
  markdown: "markdown",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  html: "html",
  htm: "html",
  xhtml: "html",
  css: "css",
  scss: "scss",
  less: "less",
  sass: "sass",
  xml: "xml",
  svg: "xml",
  xsd: "xml",
  xsl: "xml",
  xslt: "xml",
  plist: "xml",
  csproj: "xml",
  fsproj: "xml",
  vbproj: "xml",
  vcxproj: "xml",
  props: "xml",
  resx: "xml",
  xaml: "xml",
  rss: "xml",
  atom: "xml",
  wsdl: "xml",
  kml: "xml",
  gpx: "xml",
  go: "go",
  c: "c",
  // C++ highlighting is a superset that also reads C headers well (T-INV-62).
  h: "cpp",
  cc: "cpp",
  cpp: "cpp",
  cxx: "cpp",
  "c++": "cpp",
  hpp: "cpp",
  hh: "cpp",
  hxx: "cpp",
  java: "java",
  cs: "csharp",
  kt: "kotlin",
  kts: "kotlin",
  scala: "scala",
  sbt: "scala",
  dart: "dart",
  rb: "ruby",
  rake: "ruby",
  gemspec: "ruby",
  ru: "ruby",
  dockerfile: "dockerfile",
  containerfile: "dockerfile",
  diff: "diff",
  patch: "diff",
  ini: "properties",
  cfg: "properties",
  conf: "properties",
  properties: "properties",
  desktop: "properties",
  service: "properties",
  socket: "properties",
  timer: "properties",
  lua: "lua",
  swift: "swift",
  ps1: "powershell",
  psm1: "powershell",
  psd1: "powershell",
  pl: "perl",
  pm: "perl",
  proto: "protobuf",
  cmake: "cmake",
  groovy: "groovy",
  gradle: "groovy",
  r: "r",
};

/** Fence names that are neither an extension above nor a file name (```` ```golang ````, ```` ```c# ````). */
const FENCE_ALIASES: Record<string, LanguageKey> = {
  javascript: "javascript",
  typescript: "typescript",
  rust: "rust",
  python: "python",
  shell: "shell",
  golang: "go",
  csharp: "csharp",
  "c#": "csharp",
  kotlin: "kotlin",
  ruby: "ruby",
  docker: "dockerfile",
  powershell: "powershell",
  pwsh: "powershell",
  perl: "perl",
  protobuf: "protobuf",
  nginx: "nginx",
};

/** The language of a file name (and, for names without an extension, a `#!` first line), or null for plain text. */
export function languageOf(name: string, text = ""): LanguageKey | null {
  const lower = name.toLowerCase();
  if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower]!;
  // `Dockerfile.dev`, `Containerfile.prod`.
  if (/^(docker|container)file\./.test(lower)) return "dockerfile";
  const dot = lower.lastIndexOf(".");
  if (dot > 0) {
    const ext = lower.slice(dot + 1);
    return Object.hasOwn(BY_EXTENSION, ext) ? BY_EXTENSION[ext]! : null;
  }
  // Scripts without an extension: by their interpreter line.
  const first = text.slice(0, 200).split(/\r?\n|\r/, 1)[0] ?? "";
  if (first.startsWith("#!")) {
    if (/\b(ba|z|k|da)?sh\b/.test(first)) return "shell";
    if (/\bpython[0-9.]*\b/.test(first)) return "python";
    if (/\b(node|deno|bun)\b/.test(first)) return "javascript";
    if (/\bruby\b/.test(first)) return "ruby";
    if (/\bperl\b/.test(first)) return "perl";
    if (/\blua[0-9.]*\b/.test(first)) return "lua";
    if (/\bpwsh\b/.test(first)) return "powershell";
  }
  return null;
}

/** The language a Markdown fence's info word names (```` ```go ````, ```` ```yml ````, ```` ```c++ ````), or null. */
export function languageOfFence(lang: string): LanguageKey | null {
  const lower = lang.toLowerCase();
  if (Object.hasOwn(FENCE_ALIASES, lower)) return FENCE_ALIASES[lower]!;
  if (Object.hasOwn(BY_EXTENSION, lower)) return BY_EXTENSION[lower]!;
  if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower]!;
  return null;
}

/**
 * The document position of 1-based `line` and an optional `[start, end)` range within it (UTF-16 units, as
 * CodeMirror counts), clamped to the document (REQ-DOC-17).
 */
export function positionOf(
  lineStarts: (line: number) => { from: number; length: number } | null,
  lines: number,
  line: number,
  range?: [number, number],
): { anchor: number; head: number } {
  const n = Math.min(Math.max(1, line), Math.max(1, lines));
  const l = lineStarts(n) ?? { from: 0, length: 0 };
  const [a, b] = range ?? [0, 0];
  const clamp = (x: number) => l.from + Math.min(Math.max(0, x), l.length);
  return { anchor: clamp(a), head: clamp(b) };
}
