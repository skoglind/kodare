// GitHub's forms: front matter only on the first line, no inline `^[…]` footnotes.
/// <reference path="./markdown-it-footnote.d.ts" />
// (The reference: other TypeScript projects that reach this module see the plug-in's types too.)
import type { MarkdownIt, StateBlock, StateCore, Token } from "markdown-it";
import footnotePlugin from "markdown-it-footnote";

/** `info` is "yaml" or "toml". */
export function frontMatter(md: MarkdownIt): void {
  md.block.ruler.before(
    "table",
    "front_matter",
    (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
      if (startLine !== 0 || state.parentType !== "root" || state.level !== 0) return false;
      const line = (n: number) => state.src.slice(state.bMarks[n], state.eMarks[n]);
      const open = line(0).trimEnd();
      if (open !== "---" && open !== "+++") return false;
      const close = open === "---" ? /^(?:---|\.\.\.)[ \t]*$/ : /^\+\+\+[ \t]*$/;
      let end = 1;
      while (end < endLine && !close.test(line(end))) end++;
      if (end >= endLine) return false;
      if (silent) return true;
      const token = state.push("front_matter", "", 0);
      token.block = true;
      token.map = [0, end + 1];
      token.markup = open;
      token.info = open === "+++" ? "toml" : "yaml";
      token.content = state.getLines(1, end, 0, true);
      state.line = end + 1;
      return true;
    },
    { alt: [] },
  );
}

interface Notes {
  refs?: Record<string, number>;
  list?: { label?: string; count: number }[];
}

function footnoteTail(state: StateCore) {
  const notes = state.env.footnotes as Notes | undefined;
  if (!notes) return;
  const defs = new Map<string, Token[]>();
  let current: Token[] | null = null;
  let label = "";
  state.tokens = state.tokens.filter((tok) => {
    if (tok.type === "footnote_reference_open") {
      current = [];
      label = String(tok.meta!.label);
      return false;
    }
    if (tok.type === "footnote_reference_close") {
      // The first definition of a label counts.
      if (!defs.has(label)) defs.set(label, current!);
      current = null;
      return false;
    }
    if (current) {
      current.push(tok);
      return false;
    }
    return true;
  });
  const shown = notes.list ?? [];
  if (shown.length === 0) return;
  const push = (type: string, nesting: 1 | 0 | -1, meta?: Record<string, unknown>) => {
    const t = new state.Token(type, "", nesting);
    if (meta) t.meta = meta;
    state.tokens.push(t);
  };
  push("footnote_block_open", 1);
  shown.forEach((note, id) => {
    const label = note.label ?? "";
    push("footnote_open", 1, { id, label });
    state.tokens.push(...(defs.get(label) ?? []));
    // The links back go inside the note's last paragraph.
    const last = state.tokens[state.tokens.length - 1];
    const paragraphEnd = last?.type === "paragraph_close" ? state.tokens.pop()! : null;
    for (let subId = 0; subId < Math.max(1, note.count); subId++)
      push("footnote_anchor", 0, { id, subId, label });
    if (paragraphEnd) state.tokens.push(paragraphEnd);
    push("footnote_close", -1);
  });
  push("footnote_block_close", -1);
}

/** The referenced notes, numbered in reference order, in a list at the end. */
export function footnotes(md: MarkdownIt): void {
  md.use(footnotePlugin);
  md.inline.ruler.disable("footnote_inline");
  md.core.ruler.at("footnote_tail", footnoteTail);
  // The arrow alone says nothing to a screen reader.
  md.renderer.rules.footnote_anchor = (tokens, idx, options, env, self) => {
    const meta = tokens[idx]!.meta as { id: number; subId: number };
    let id = self.rules.footnote_anchor_name!(tokens, idx, options, env, self);
    if (meta.subId > 0) id += `:${meta.subId}`;
    return ` <a href="#fnref${id}" class="footnote-backref" title="Back to the reference">↩︎</a>`;
  };
}

const ALERT = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;
const ALERT_TITLES: Readonly<Record<string, string>> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

function alertKind(firstText: string): string | null {
  return ALERT.exec(firstText)?.[1]?.toLowerCase() ?? null;
}

export function alerts(md: MarkdownIt): void {
  md.core.ruler.push("gfm_alerts", (state) => {
    const tokens = state.tokens;
    for (let i = 0; i < tokens.length; i++) {
      const quote = tokens[i]!;
      const inline = tokens[i + 2];
      if (quote.type !== "blockquote_open" || tokens[i + 1]?.type !== "paragraph_open") continue;
      if (inline?.type !== "inline") continue;
      const kind = alertKind(inline.content);
      if (!kind) continue;
      quote.attrJoin("class", `md-alert md-alert-${kind}`);
      const children = inline.children ?? [];
      const first = children[0];
      if (first?.type === "text") {
        first.content = first.content.replace(/^\[![A-Za-z]+\][ \t]*/, "");
        if (first.content === "") children.shift();
      }
      if (children[0]?.type === "softbreak") children.shift();
      const title = new state.Token("alert_title", "", 0);
      title.block = true;
      title.meta = { kind };
      // A marker alone in its paragraph: the paragraph goes.
      tokens.splice(i + 1, children.length === 0 ? 3 : 0, title);
    }
  });
  md.renderer.rules.alert_title = (tokens, idx) =>
    `<p class="md-alert-title">${ALERT_TITLES[String(tokens[idx]!.meta!.kind)] ?? ""}</p>\n`;
}
