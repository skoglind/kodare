// The app's stylesheets do not reach the shadow root, but the theme's custom properties inherit
// into it.
export const PREVIEW_CSS = `
.md {
  display: block; margin: 0; padding: 12px 18px; background: var(--panel); color: var(--md-text);
  font: var(--size-l)/1.6 var(--font-ui); overflow-wrap: anywhere;
  -webkit-user-select: text; user-select: text; cursor: text;
}
.md.md--compact { padding: 0; background: transparent; font-size: var(--size-m); line-height: 1.55; }
.md--compact > :first-child { margin-top: 0; }
.md--compact > :last-child { margin-bottom: 0; }
.md--compact p, .md--compact ul, .md--compact ol, .md--compact pre, .md--compact blockquote { margin: 0.5em 0; }
.md--compact h1, .md--compact h2, .md--compact h3 { font-size: var(--size-l); margin: 0.8em 0 0.4em; }
.md--compact pre.md-code { padding: 8px 10px; }
.md input[type="checkbox"] {
  display: inline-grid; place-content: center; box-sizing: border-box; width: 14px; height: 14px;
  margin-block: 0; vertical-align: -2px; appearance: none;
  background: var(--panel); border: 1px solid var(--control-border); border-radius: var(--radius-m);
}
.md input[type="checkbox"]:checked { background: var(--accent); border-color: var(--accent); }
.md input[type="checkbox"]:checked::before {
  content: ""; box-sizing: border-box; width: 5px; height: 9px;
  border: solid var(--on-fill); border-width: 0 2px 2px 0; transform: translateY(-1px) rotate(45deg);
}
.md input[type="checkbox"]:not([disabled]) { cursor: pointer; }
.md h1, .md h2 { border-bottom: 1px solid var(--md-rule); padding-bottom: 0.2em; }
.md a { color: var(--link); }
.md code { font-family: var(--font-mono); font-size: var(--size-m); background: var(--md-code-bg); padding: 1px 4px; border-radius: var(--radius-m); }
.md pre.md-code { background: var(--md-pre-bg); padding: 10px 12px; border-radius: var(--radius); overflow: auto; }
.md pre.md-code code { background: none; padding: 0; }
.md table { border-collapse: collapse; }
.md th, .md td { border: 1px solid var(--md-rule); padding: 4px 8px; }
.md blockquote { margin: 0; padding-left: 12px; border-left: 3px solid var(--md-rule); color: var(--md-muted); }
.md li.task-list-item { list-style: none; }
.md img { max-width: 100%; }
.md .md-remote-image, .md .md-blocked-image { color: var(--md-muted); font-style: italic; }
.md .md-mermaid { contain: paint; overflow-x: auto; }
.md pre:focus-visible, .md .md-mermaid:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.md .md-mermaid-error { color: var(--md-error); }
.md .md-hidden-char { font: var(--size-xs)/1.2 var(--font-mono); color: var(--md-error); border: 1px solid currentColor; border-radius: var(--radius-m); padding: 0 2px; margin: 0 1px; white-space: nowrap; }
.md .md-hidden-char { unicode-bidi: isolate; }
.md kbd { font: var(--size-s)/1.4 var(--font-mono); padding: 0 5px; border: 1px solid var(--md-rule); border-bottom-width: 2px; border-radius: var(--radius); background: var(--md-code-bg); white-space: nowrap; }
.md details { margin: 0.5em 0; }
.md summary { cursor: pointer; }
.md .md-front-matter { border: 1px solid var(--md-rule); border-radius: var(--radius); margin: 0 0 1em; }
.md .md-front-matter-label { margin: 0; padding: 2px 10px; font-size: var(--size-s); color: var(--md-muted); border-bottom: 1px solid var(--md-rule); }
.md .md-front-matter pre.md-code { margin: 0; border-radius: 0 0 var(--radius) var(--radius); }
.md blockquote.md-alert { color: var(--md-text); border-left-color: var(--md-alert, var(--md-rule)); }
.md .md-alert-note { --md-alert: var(--info-2); }
.md .md-alert-tip { --md-alert: var(--success); }
.md .md-alert-important { --md-alert: var(--info); }
.md .md-alert-warning { --md-alert: var(--warning); }
.md .md-alert-caution { --md-alert: var(--danger); }
.md .md-alert-title { margin: 0.4em 0 0.2em; font-weight: 600; color: var(--md-alert, var(--md-rule)); }
.md .footnotes-sep { margin-top: 2em; border: 0; border-top: 1px solid var(--md-rule); }
.md .footnotes { font-size: var(--size-m); color: var(--md-muted); }
.md .footnote-item { display: flex; gap: 6px; align-items: baseline; }
.md li.footnote-item { display: list-item; }
.md .footnote-item p { margin: 0.25em 0; }
.md .footnote-ref { font-size: var(--size-xs); }
.md .footnote-backref { text-decoration: none; }
.tok-keyword { color: var(--syn-keyword); } .tok-string, .tok-string2 { color: var(--syn-string); }
.tok-number, .tok-bool, .tok-atom { color: var(--syn-number); } .tok-comment { color: var(--syn-comment); font-style: italic; }
.tok-variableName.tok-definition, .tok-function { color: var(--syn-function); } .tok-typeName, .tok-className { color: var(--syn-type); }
.tok-propertyName { color: var(--syn-property); } .tok-meta { color: var(--syn-meta); }
.tok-tagName { color: var(--syn-keyword); } .tok-attributeName { color: var(--syn-property); }
.tok-attributeValue, .tok-inserted { color: var(--syn-string); } .tok-deleted { color: var(--syn-number); }
.tok-standard { color: var(--syn-function); }
`;
