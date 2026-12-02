// The CodeMirror grammar of each language key (languages.ts), shared by the editor (CodeView.tsx) and the highlighted
// Markdown fences (markdown/render.ts). The common languages are in the start bundle (HTML and CSS come with the
// Markdown grammar anyway); the others are legacy stream modes loaded on first use (T-INV-62, DOC-03), each its own
// small chunk. Every grammar is made once and kept: a new instance would reset the parse tree on every reconfigure
// (F-T-M4-01-03).
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { LanguageSupport, StreamLanguage, type StreamParser } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import type { LanguageKey } from "./languages";

const stream = <T>(parser: StreamParser<T>) => new LanguageSupport(StreamLanguage.define(parser));

/** How each grammar is made: at once for the bundled ones, by a dynamic import for the rest. */
const MAKE: Record<LanguageKey, () => LanguageSupport | Promise<LanguageSupport>> = {
  json: () => json(),
  // JSON with comments: the JavaScript grammar reads comments; the strict JSON one marks them as errors.
  jsonc: () => javascript(),
  yaml: () => yaml(),
  toml: () => stream(toml),
  sql: () => sql(),
  javascript: () => javascript(),
  jsx: () => javascript({ jsx: true }),
  typescript: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }),
  rust: () => rust(),
  python: () => python(),
  markdown: () => markdown(),
  shell: () => stream(shell),
  html: () => html(),
  css: () => css(),
  scss: async () => stream((await import("@codemirror/legacy-modes/mode/css")).sCSS),
  less: async () => stream((await import("@codemirror/legacy-modes/mode/css")).less),
  sass: async () => stream((await import("@codemirror/legacy-modes/mode/sass")).sass),
  xml: async () => stream((await import("@codemirror/legacy-modes/mode/xml")).xml),
  go: async () => stream((await import("@codemirror/legacy-modes/mode/go")).go),
  c: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).c),
  cpp: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).cpp),
  java: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).java),
  csharp: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).csharp),
  kotlin: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).kotlin),
  scala: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).scala),
  dart: async () => stream((await import("@codemirror/legacy-modes/mode/clike")).dart),
  ruby: async () => stream((await import("@codemirror/legacy-modes/mode/ruby")).ruby),
  dockerfile: async () =>
    stream((await import("@codemirror/legacy-modes/mode/dockerfile")).dockerFile),
  diff: async () => stream((await import("@codemirror/legacy-modes/mode/diff")).diff),
  properties: async () =>
    stream((await import("@codemirror/legacy-modes/mode/properties")).properties),
  lua: async () => stream((await import("@codemirror/legacy-modes/mode/lua")).lua),
  swift: async () => stream((await import("@codemirror/legacy-modes/mode/swift")).swift),
  powershell: async () =>
    stream((await import("@codemirror/legacy-modes/mode/powershell")).powerShell),
  perl: async () => stream((await import("@codemirror/legacy-modes/mode/perl")).perl),
  protobuf: async () => stream((await import("@codemirror/legacy-modes/mode/protobuf")).protobuf),
  cmake: async () => stream((await import("@codemirror/legacy-modes/mode/cmake")).cmake),
  nginx: async () => stream((await import("@codemirror/legacy-modes/mode/nginx")).nginx),
  groovy: async () => stream((await import("@codemirror/legacy-modes/mode/groovy")).groovy),
  r: async () => stream((await import("@codemirror/legacy-modes/mode/r")).r),
};

/** Every language with a grammar (the frozen-prototype probe loads them all, tests/frozen/grammars.mjs). */
export const GRAMMAR_KEYS = Object.keys(MAKE) as LanguageKey[];

const ready = new Map<LanguageKey, LanguageSupport>();
const loading = new Map<LanguageKey, Promise<LanguageSupport>>();
/** Grammars whose chunk failed to load: shown as plain text, not retried (a re-render would ask again). */
const failed = new Set<LanguageKey>();

/** The grammar of `key` if it is at hand now; otherwise undefined, and its loading has started. */
export function grammarNow(key: LanguageKey): LanguageSupport | undefined {
  const known = ready.get(key);
  if (known || failed.has(key) || loading.has(key)) return known;
  const made = MAKE[key]();
  if (made instanceof LanguageSupport) {
    ready.set(key, made);
    return made;
  }
  const pending = made.then(
    (grammar) => {
      ready.set(key, grammar);
      loading.delete(key);
      return grammar;
    },
    (e: unknown) => {
      failed.add(key);
      loading.delete(key);
      throw e;
    },
  );
  // Nobody may wait for it (a render that only started it): a failure is not an unhandled rejection.
  pending.catch(() => undefined);
  loading.set(key, pending);
  return undefined;
}

/** The loading of `key`'s grammar while it is under way (started by `grammarNow`), else undefined. */
export function grammarArriving(key: LanguageKey): Promise<LanguageSupport> | undefined {
  return loading.get(key);
}

/** The grammar of `key`, loading it first if needed; rejects when its chunk cannot be loaded. */
export function loadGrammar(key: LanguageKey): Promise<LanguageSupport> {
  const now = grammarNow(key);
  if (now) return Promise.resolve(now);
  return loading.get(key) ?? Promise.reject(new Error(`The ${key} grammar could not be loaded`));
}
