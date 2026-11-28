// Styles inside the preview's shadow root (the app's stylesheets do not reach it).
export const PREVIEW_CSS = `
.md {
  display: block; margin: 0; padding: 12px 18px; background: #111923; color: #d7dde6;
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
.md h1, .md h2 { border-bottom: 1px solid #253041; padding-bottom: 0.2em; }
.md a { color: #82aaff; }
.md code { font-family: ui-monospace, monospace; font-size: 13px; background: #1a2330; padding: 1px 4px; border-radius: 3px; }
.md pre.md-code { background: #0b1017; padding: 10px 12px; border-radius: 4px; overflow: auto; }
.md pre.md-code code { background: none; padding: 0; }
.md table { border-collapse: collapse; }
.md th, .md td { border: 1px solid #253041; padding: 4px 8px; }
.md blockquote { margin: 0; padding-left: 12px; border-left: 3px solid #253041; color: #9aa5b4; }
.md li.task-list-item { list-style: none; }
.md img { max-width: 100%; }
.md .md-remote-image, .md .md-blocked-image { color: #9aa5b4; font-style: italic; }
.md .md-mermaid svg { max-width: 100%; height: auto; }
.md .md-mermaid-error { color: #f07178; }
.tok-keyword { color: #c792ea; } .tok-string, .tok-string2 { color: #c3e88d; }
.tok-number, .tok-bool, .tok-atom { color: #f78c6c; } .tok-comment { color: #8b98ad; font-style: italic; }
.tok-variableName.tok-definition, .tok-function { color: #82aaff; } .tok-typeName, .tok-className { color: #ffcb6b; }
.tok-propertyName { color: #89ddff; } .tok-meta { color: #9aa5b4; }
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
.md-wysiwyg .md .md-raw { cursor: default; border-left: 2px solid #253041; padding-left: 8px; }
.md-wysiwyg .md .md-raw-source { margin: 0; color: #9aa5b4; font: 12px/1.5 ui-monospace, monospace; white-space: pre-wrap; }
.md-wysiwyg .md .ProseMirror-selectednode { outline: 2px solid #82aaff; }
.md-wysiwyg .md input[type="checkbox"] { cursor: pointer; }
`;
