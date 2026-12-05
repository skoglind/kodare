// AC-M3-45 (REQ-UI-01): the UI is English. Fails on Swedish letters or whole Swedish words from a denylist in the
// string literals (and JSX text) of non-test files under src/, and in the string literals of non-test Rust code
// under src-tauri/src and src-tauri/crates (user-facing error messages are built from them). Comments are not checked.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { parseSync } from "vite";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");

const SWEDISH_LETTERS = /[åäöÅÄÖ]/;
const DENYLIST = [
  "spara",
  "avbryt",
  "stäng",
  "öppna",
  "mapp",
  "mappen",
  "mappar",
  "sök",
  "fel",
  "inställningar",
  "filen",
  "filer",
  "radera",
  "kopiera",
  "klistra",
  "ångra",
  "dölj",
  "visa",
  "hjälp",
  "byt",
  "nytt",
  "ladda",
];
const WORDS = new RegExp(`(?<!\\p{L})(${DENYLIST.join("|")})(?!\\p{L})`, "iu");

/** Why `text` is not English, or null. */
export function swedish(text: string): string | null {
  const letter = SWEDISH_LETTERS.exec(text);
  if (letter) return `Swedish letter "${letter[0]}"`;
  const word = WORDS.exec(text);
  return word ? `Swedish word "${word[1]}"` : null;
}

function files(dir: string, ext: RegExp): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...files(path, ext));
    else if (ext.test(name)) out.push(path);
  }
  return out;
}

/** String literals, template parts and JSX text of a TypeScript file, with their lines (parsed by oxc). */
function tsTexts(path: string): { text: string; line: number }[] {
  const code = readFileSync(path, "utf8");
  const { program, errors } = parseSync(path, code, { lang: path.endsWith(".tsx") ? "tsx" : "ts" });
  expect(errors, path).toEqual([]);
  const lineAt = (offset: number) => code.slice(0, offset).split("\n").length;
  const out: { text: string; line: number }[] = [];
  const visit = (node: unknown, key: string) => {
    if (Array.isArray(node)) return node.forEach((n) => visit(n, key));
    if (!node || typeof node !== "object") return;
    const n = node as { type?: string; value?: unknown; start?: number };
    // Module specifiers (`import … from "…"`) are not UI text.
    if (key === "source") return;
    if (n.type === "Literal" && typeof n.value === "string")
      out.push({ text: n.value, line: lineAt(n.start!) });
    else if (n.type === "TemplateElement") {
      const v = n.value as { cooked: string | null; raw: string };
      out.push({ text: v.cooked ?? v.raw, line: lineAt(n.start!) });
    } else if (n.type === "JSXText" && typeof n.value === "string") {
      out.push({ text: n.value, line: lineAt(n.start!) });
    }
    for (const [k, v] of Object.entries(node)) if (v && typeof v === "object") visit(v, k);
  };
  visit(program, "");
  return out;
}

/** String literals of Rust code outside comments and `#[cfg(test)]` modules, with their lines. */
export function rustTexts(code: string): { text: string; line: number }[] {
  const cut = code.search(/#\[cfg\(test\)\]/);
  const body = cut < 0 ? code : code.slice(0, cut);
  const out: { text: string; line: number }[] = [];
  let line = 1;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === "\n") line++;
    else if (c === "/" && body[i + 1] === "/") {
      while (i < body.length && body[i] !== "\n") i++;
      line++;
    } else if (c === "/" && body[i + 1] === "*") {
      const end = body.indexOf("*/", i + 2);
      line += (body.slice(i, end).match(/\n/g) ?? []).length;
      i = end < 0 ? body.length : end + 1;
    } else if (c === "'" && /^'(?:\\.|[^\\'])'/.test(body.slice(i, i + 4))) {
      i = body.indexOf("'", i + 1 + (body[i + 1] === "\\" ? 1 : 0)); // a char literal
    } else if (
      (c === "r" || (c === "b" && body[i + 1] === "r")) &&
      !/[\w$]/.test(body[i - 1] ?? "") &&
      /^b?r#*"/.test(body.slice(i, i + 40))
    ) {
      // A raw string `r"…"`, `r#"…"#`, `br"…"` (F-M3-R-02): no escapes; it ends at `"` + the same number of `#`.
      const open = /^b?r(#*)"/.exec(body.slice(i))!;
      const close = `"${open[1]}`;
      const startText = i + open[0].length;
      const end = body.indexOf(close, startText);
      const text = body.slice(startText, end < 0 ? body.length : end);
      out.push({ text, line });
      line += (text.match(/\n/g) ?? []).length;
      i = end < 0 ? body.length : end + close.length - 1;
    } else if (c === '"') {
      const start = line;
      let text = "";
      for (i++; i < body.length && body[i] !== '"'; i++) {
        if (body[i] === "\\") text += body[++i];
        else text += body[i];
        if (body[i] === "\n") line++;
      }
      out.push({ text, line: start });
    }
  }
  return out;
}

describe("the UI is English (AC-M3-45)", () => {
  it("the check itself catches Swedish letters and denylisted words, not English", () => {
    expect(tsTexts(join(root, "tests", "language.test.ts")).some((t) => t.text === "spara")).toBe(
      true,
    );
    expect(swedish("Spara filen")).toMatch(/Swedish word/);
    expect(swedish("Could not öpen")).toMatch(/Swedish letter/);
    expect(swedish("Avbryt")).toMatch(/Swedish word/);
    expect(swedish("Search in files")).toBeNull();
    expect(swedish("visual felt mapped")).toBeNull(); // whole words only
    // Raw strings with quotes inside do not throw the scanner off (F-M3-R-02).
    expect(
      rustTexts('let s = r#"say "a" /* not a comment"#;\nlet t = "sök";').map((t) => t.text),
    ).toEqual(['say "a" /* not a comment', "sök"]);
    expect(
      rustTexts('// "spara"\nlet x = "ok"; /* "fel" */ let c = \'"\'; let y = "sök";'),
    ).toEqual([
      { text: "ok", line: 2 },
      { text: "sök", line: 2 },
    ]);
  });

  // It reads every source file: seconds on a slow runner (macOS Intel, TASK-000023).
  it("no Swedish in the frontend's strings", () => {
    const problems: string[] = [];
    for (const path of files(join(root, "src"), /\.tsx?$/)) {
      if (/\.test\.tsx?$/.test(path) || path.includes(`${join("src", "test")}`)) continue;
      for (const { text, line } of tsTexts(path)) {
        const why = swedish(text);
        if (why)
          problems.push(`${relative(root, path)}:${line}: ${why} in ${JSON.stringify(text)}`);
      }
    }
    expect(problems).toEqual([]);
  }, 30_000);

  it("no Swedish in the backend's strings (user-facing errors)", () => {
    const problems: string[] = [];
    const rustFiles = [
      ...files(join(root, "src-tauri", "src"), /\.rs$/),
      ...files(join(root, "src-tauri", "crates"), /\.rs$/),
    ];
    for (const path of rustFiles) {
      for (const { text, line } of rustTexts(readFileSync(path, "utf8"))) {
        const why = swedish(text);
        if (why)
          problems.push(`${relative(root, path)}:${line}: ${why} in ${JSON.stringify(text)}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
