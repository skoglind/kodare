import { fileTypeField } from "./fileTypes";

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
  ".env": "properties",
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
  // Commonly carry comments.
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
  ".editorconfig": "properties",
  ".gitconfig": "properties",
  ".gitmodules": "properties",
  ".npmrc": "properties",
  ".flake8": "properties",
  ".pylintrc": "properties",
};

const BY_EXTENSION: Record<string, LanguageKey> = {
  ...(fileTypeField("language") as Record<string, LanguageKey>),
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
  // C++ highlighting is a superset that also reads C headers well.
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

/** Neither an extension above nor a file name. */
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

/** `text` for the `#!` line of a name without an extension. */
export function languageOf(name: string, text = ""): LanguageKey | null {
  const lower = name.toLowerCase();
  if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower]!;
  if (/^(docker|container)file\./.test(lower)) return "dockerfile";
  const dot = lower.lastIndexOf(".");
  if (dot > 0) {
    const ext = lower.slice(dot + 1);
    return Object.hasOwn(BY_EXTENSION, ext) ? BY_EXTENSION[ext]! : null;
  }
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

export function languageOfFence(lang: string): LanguageKey | null {
  const lower = lang.toLowerCase();
  if (Object.hasOwn(FENCE_ALIASES, lower)) return FENCE_ALIASES[lower]!;
  if (Object.hasOwn(BY_EXTENSION, lower)) return BY_EXTENSION[lower]!;
  if (Object.hasOwn(BY_NAME, lower)) return BY_NAME[lower]!;
  return null;
}

/** 1-based `line`, `[start, end)` in UTF-16 units; clamped to the document. */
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
