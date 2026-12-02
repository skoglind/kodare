// Markdown beyond CommonMark and GFM tables (T-INV-66; DOC-18, DOC-19), shared by the preview (render.ts) and the
// editable preview's parser (wysiwyg/model.ts), so both read a document the same way:
// - front matter: a `---` (YAML) or `+++` (TOML) block on the document's first line, up to its closing line;
// - footnotes (`[^label]` and `[^label]: text`; GitHub's form — inline `^[…]` notes are left out);
// - GitHub alerts: a quote whose first line is `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]` or `[!CAUTION]`.
/// <reference path="./markdown-it-footnote.d.ts" />
// (The reference: other TypeScript projects that reach this module, the E2E one, see the plug-in's types too.)
import type MarkdownIt from "markdown-it";
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs";
import type StateCore from "markdown-it/lib/rules_core/state_core.mjs";
import type Token from "markdown-it/lib/token.mjs";
import footnotePlugin from "markdown-it-footnote";

/** A `front_matter` token: `info` "yaml" or "toml", `content` the text between the fences. */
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

/**
 * How footnotes are put together after parsing:
 * - "read": as GitHub does — the referenced notes, numbered in reference order, in a list at the end;
 * - "page": every definition in the text (the editable preview renders one block at a time, so a note's reference is
 *   usually in another block), labelled by its label, without ids or links back;
 * - "model": definitions are only taken out of the token stream (the editor keeps them as written).
 */
export type FootnoteMode = "read" | "page" | "model";

interface Notes {
  refs?: Record<string, number>;
  list?: { label?: string; count: number }[];
}

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function footnoteTail(mode: FootnoteMode, list: boolean) {
  return (state: StateCore) => {
    const notes = state.env.footnotes as Notes | undefined;
    if (!notes) return;
    const defs = new Map<string, Token[]>();
    const order: string[] = [];
    let current: Token[] | null = null;
    let label = "";
    state.tokens = state.tokens.filter((tok) => {
      if (tok.type === "footnote_reference_open") {
        current = [];
        label = String(tok.meta.label);
        return false;
      }
      if (tok.type === "footnote_reference_close") {
        // The first definition of a label counts.
        if (!defs.has(label)) {
          defs.set(label, current!);
          order.push(label);
        }
        current = null;
        return false;
      }
      if (current) {
        current.push(tok);
        return false;
      }
      return true;
    });
    if (mode === "model" || !list) return;
    const shown = [...(notes.list ?? [])];
    if (mode === "page")
      for (const l of order)
        if (!shown.some((n) => n.label === l)) shown.push({ label: l, count: 0 });
    if (shown.length === 0) return;
    const push = (type: string, nesting: 1 | 0 | -1, meta?: object) => {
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
      if (mode === "read")
        for (let subId = 0; subId < Math.max(1, note.count); subId++)
          push("footnote_anchor", 0, { id, subId, label });
      if (paragraphEnd) state.tokens.push(paragraphEnd);
      push("footnote_close", -1);
    });
    push("footnote_block_close", -1);
  };
}

/** Footnotes, put together as `mode` says; `list` false leaves the notes themselves out (references only). */
export function footnotes(md: MarkdownIt, mode: FootnoteMode, list = true): void {
  md.use(footnotePlugin);
  md.inline.ruler.disable("footnote_inline");
  md.core.ruler.at("footnote_tail", footnoteTail(mode, list));
  const rules = md.renderer.rules;
  if (mode === "read") {
    // The link back says where it goes (the arrow alone says nothing to a screen reader).
    rules.footnote_anchor = (tokens, idx, options, env, self) => {
      const meta = tokens[idx]!.meta as { id: number; subId: number };
      let id = self.rules.footnote_anchor_name!(tokens, idx, options, env, self);
      if (meta.subId > 0) id += `:${meta.subId}`;
      return ` <a href="#fnref${id}" class="footnote-backref" title="Back to the reference">↩︎</a>`;
    };
  }
  if (mode === "page") {
    const label = (tokens: Token[], idx: number) => escape(String(tokens[idx]!.meta.label ?? ""));
    rules.footnote_ref = (tokens, idx) =>
      `<sup class="footnote-ref" title="Footnote ${label(tokens, idx)}">${label(tokens, idx)}</sup>`;
    rules.footnote_block_open = () => '<div class="footnotes">\n';
    rules.footnote_block_close = () => "</div>\n";
    rules.footnote_open = (tokens, idx) =>
      `<div class="footnote-item"><sup class="footnote-label">${label(tokens, idx)}</sup>`;
    rules.footnote_close = () => "</div>\n";
  }
}

const ALERT = /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i;
export const ALERT_TITLES: Readonly<Record<string, string>> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

/** The kind of alert a quote's first line names (`[!NOTE]` …), or null. */
export function alertKind(firstText: string): string | null {
  return ALERT.exec(firstText)?.[1]?.toLowerCase() ?? null;
}

/** GitHub alerts: the quote gets `md-alert md-alert-<kind>` and a title instead of its marker line. */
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
    `<p class="md-alert-title">${ALERT_TITLES[String(tokens[idx]!.meta.kind)] ?? ""}</p>\n`;
}
