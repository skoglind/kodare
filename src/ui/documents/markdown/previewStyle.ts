// Styles inside the preview's shadow root (the app's stylesheets do not reach it, but the theme's custom properties
// inherit into it, so every colour is a theme token: T-THEME-a, TH-01).
export const PREVIEW_CSS = `
.md {
  display: block; margin: 0; padding: 12px 18px; background: var(--panel); color: var(--md-text);
  font: 14px/1.6 system-ui, sans-serif; overflow-wrap: anywhere;
  -webkit-user-select: text; user-select: text; cursor: text;
}
.md.md--compact { padding: 0; background: transparent; font-size: 13px; line-height: 1.55; }
.md--compact > :first-child { margin-top: 0; }
.md--compact > :last-child { margin-bottom: 0; }
.md--compact p, .md--compact ul, .md--compact ol, .md--compact pre, .md--compact blockquote { margin: 0.5em 0; }
.md--compact h1, .md--compact h2, .md--compact h3 { font-size: 14px; margin: 0.8em 0 0.4em; }
.md--compact pre.md-code { padding: 8px 10px; }
.md input[type="checkbox"]:not([disabled]) { cursor: pointer; }
.md h1, .md h2 { border-bottom: 1px solid var(--md-rule); padding-bottom: 0.2em; }
.md a { color: var(--link); }
.md code { font-family: ui-monospace, monospace; font-size: 13px; background: var(--md-code-bg); padding: 1px 4px; border-radius: 3px; }
.md pre.md-code { background: var(--md-pre-bg); padding: 10px 12px; border-radius: 4px; overflow: auto; }
.md pre.md-code code { background: none; padding: 0; }
.md table { border-collapse: collapse; }
.md th, .md td { border: 1px solid var(--md-rule); padding: 4px 8px; }
.md blockquote { margin: 0; padding-left: 12px; border-left: 3px solid var(--md-rule); color: var(--md-muted); }
.md li.task-list-item { list-style: none; }
.md img { max-width: 100%; }
.md .md-remote-image, .md .md-blocked-image { color: var(--md-muted); font-style: italic; }
.md .md-mermaid { contain: paint; }
.md .md-mermaid svg { max-width: 100%; height: auto; }
.md .md-mermaid-error { color: var(--md-error); }
.md .md-hidden-char, .md .md-hidden-mark::before { font: 11px/1.2 ui-monospace, monospace; color: var(--md-error); border: 1px solid currentColor; border-radius: 3px; padding: 0 2px; margin: 0 1px; white-space: nowrap; }
.md .md-hidden-char { unicode-bidi: isolate; }
.md .md-hidden-mark { unicode-bidi: isolate; }
.md .md-hidden-mark::before { content: attr(data-hidden); }
.md kbd { font: 12px/1.4 ui-monospace, monospace; padding: 0 5px; border: 1px solid var(--md-rule); border-bottom-width: 2px; border-radius: 4px; background: var(--md-code-bg); white-space: nowrap; }
.md details { margin: 0.5em 0; }
.md summary { cursor: pointer; }
.md .md-front-matter { border: 1px solid var(--md-rule); border-radius: 4px; margin: 0 0 1em; }
.md .md-front-matter-label { margin: 0; padding: 2px 10px; font-size: 12px; color: var(--md-muted); border-bottom: 1px solid var(--md-rule); }
.md .md-front-matter pre.md-code { margin: 0; border-radius: 0 0 4px 4px; }
.md blockquote.md-alert { color: var(--md-text); border-left-color: var(--md-alert, var(--md-rule)); }
.md .md-alert-note { --md-alert: var(--link); }
.md .md-alert-tip { --md-alert: var(--success); }
.md .md-alert-important { --md-alert: var(--accent); }
.md .md-alert-warning { --md-alert: var(--warning); }
.md .md-alert-caution { --md-alert: var(--danger); }
.md .md-alert-title { margin: 0.4em 0 0.2em; font-weight: 600; color: var(--md-alert, var(--md-rule)); }
.md .footnotes-sep { margin-top: 2em; border: 0; border-top: 1px solid var(--md-rule); }
.md .footnotes { font-size: 13px; color: var(--md-muted); }
.md .footnote-item { display: flex; gap: 6px; align-items: baseline; }
.md li.footnote-item { display: list-item; }
.md .footnote-item p { margin: 0.25em 0; }
.md .footnote-label, .md .footnote-ref { font-size: 11px; }
.md .footnote-backref { text-decoration: none; }
.tok-keyword { color: var(--syn-keyword); } .tok-string, .tok-string2 { color: var(--syn-string); }
.tok-number, .tok-bool, .tok-atom { color: var(--syn-number); } .tok-comment { color: var(--syn-comment); font-style: italic; }
.tok-variableName.tok-definition, .tok-function { color: var(--syn-function); } .tok-typeName, .tok-className { color: var(--syn-type); }
.tok-propertyName { color: var(--syn-property); } .tok-meta { color: var(--syn-meta); }
.tok-tagName { color: var(--syn-keyword); } .tok-attributeName { color: var(--syn-property); }
.tok-attributeValue, .tok-inserted { color: var(--syn-string); } .tok-deleted { color: var(--syn-number); }
.tok-standard { color: var(--syn-function); }
`;

/** Every selector of `css` (plain rules only) put under `scope`. An at-rule or `:host` would not be scoped right by
 * this, so it is refused (F-M13-A-02); the test runs it over PREVIEW_CSS. */
export function scoped(css: string, scope: string): string {
  if (/@|:host/.test(css)) throw new Error("scoped(): at-rules and :host are not supported");
  return css.replace(
    /([^{}]+)\{/g,
    (_m, selectors: string) =>
      `${selectors
        .split(",")
        .map((sel) => `${scope} ${sel.trim()}`)
        .join(", ")} {`,
  );
}

/** The preview's rules for the editable preview, which lives in the page (ProseMirror needs the document's
 * selection, D-087): every selector is put under `.md-wysiwyg`, plus the editor's own needs. */
export const WYSIWYG_CSS =
  scoped(PREVIEW_CSS, ".md-wysiwyg") +
  `
.md-wysiwyg .md { outline: none; white-space: pre-wrap; word-wrap: break-word; min-height: 100%; box-sizing: border-box; }
.md-wysiwyg .md li { position: relative; }
.md-wysiwyg .md li.task-list-item { display: flex; gap: 6px; align-items: baseline; }
.md-wysiwyg .md li.task-list-item > div { flex: 1; min-width: 0; }
.md-wysiwyg .md li > div > p:first-child { margin-top: 0; }
.md-wysiwyg .md .md-raw { cursor: default; border-left: 2px solid var(--md-rule); padding-left: 8px; }
.md-wysiwyg .md .md-raw-source { margin: 0; color: var(--md-muted); font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; }
.md-wysiwyg .md .ProseMirror-selectednode { outline: 2px solid var(--link); }
.md-wysiwyg .md input[type="checkbox"] { cursor: pointer; }
.md-wysiwyg .md code.md-html-tag { color: var(--md-muted); font-size: 12px; }
.md-wysiwyg .md th, .md-wysiwyg .md td { min-width: 3em; }
.md-wysiwyg .md th { text-align: left; }
.md-wysiwyg .md th[align="center"], .md-wysiwyg .md td[align="center"] { text-align: center; }
.md-wysiwyg .md th[align="right"], .md-wysiwyg .md td[align="right"] { text-align: right; }
`;
