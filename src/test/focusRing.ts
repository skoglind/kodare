// The one keyboard focus ring (T-INV-46, D-270), read from the style sheets as text (jsdom computes no styles):
// base.css draws it on every `:focus-visible`; a component rule that sets `outline` itself is an exception to it.

/** The style sheets of the main window, in their order (src/main.tsx). */
export const STYLE_SHEETS = ["base", "shell", "inbox", "tasks"].map((f) => `src/styles/${f}.css`);

/** A file of the repository as text (node:fs, which the app's types do not know; vitest drops `?raw` CSS). */
export async function readText(path: string): Promise<string> {
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
    readFileSync(p: string, enc: string): string;
  };
  return fs.readFileSync(path, "utf8");
}

/** The ring itself: `:where(:focus-visible)` with a 2 px `--focus-ring` outline. */
export const hasGlobalRing = (baseCss: string): boolean =>
  /:where\(:focus-visible\)\s*\{\s*outline:\s*2px solid var\(--focus-ring\);/.test(
    baseCss.replace(/\/\*[\s\S]*?\*\//g, ""),
  );

/** Splits a selector list at its top-level commas. */
function selectors(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "(") depth++;
    else if (list[i] === ")") depth--;
    else if (list[i] === "," && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  }
  out.push(list.slice(from));
  return out.map((s) => s.trim()).filter((s) => s !== "");
}

export interface OutlineRule {
  /** The selector as written. */
  selector: string;
  /** The `outline` it sets ("none", "1px solid var(--accent)", …). */
  outline: string;
}

/** Every rule outside the global ring that sets `outline` (not just its offset). */
export function outlineRules(css: string): OutlineRule[] {
  const text = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: OutlineRule[] = [];
  for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const decl = /(?:^|;)\s*outline\s*:\s*([^;]+)/.exec(m[2]!);
    if (!decl) continue;
    for (const selector of selectors(m[1]!)) {
      if (selector === ":where(:focus-visible)") continue;
      out.push({ selector, outline: decl[1]!.trim() });
    }
  }
  return out;
}

/** The selector without the states it applies in, to test which elements it reaches. */
export const atRest = (selector: string): string =>
  selector.replace(/:(focus-visible|focus-within|focus|hover|active)\b/g, "").trim() || "*";
