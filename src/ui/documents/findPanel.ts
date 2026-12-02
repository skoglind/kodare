// Find, replace and go to line in the CodeMirror views (T-INV-18, DOC-01, D-197): CodeMirror's search engine with a
// small Kodare panel. Ctrl+F find, Ctrl+H replace, Ctrl+G go to line, F3 / Shift+F3 (and Enter / Shift+Enter in the
// field) next / previous, Escape back to the text. The keys are an editor keymap: they act only while a document
// editor or its panel has the focus, so the terminal never sees them taken, and the global shortcuts (shortcuts.ts,
// caught on the window first) are not shadowed. Read-only views (View, Raw, a locked file, a decision file) find but
// do not replace: the replace row is hidden, also when the mode changes with the panel open, and CodeMirror's replace
// commands refuse a read-only state. Replacements are ordinary edits, so lineBreaks.ts keeps every line's break.
import {
  closeSearchPanel,
  findNext,
  findPrevious,
  getSearchQuery,
  gotoLine,
  openSearchPanel,
  replaceAll,
  replaceNext,
  search,
  SearchQuery,
  setSearchQuery,
} from "@codemirror/search";
import { EditorState, type Extension } from "@codemirror/state";
import {
  EditorView,
  keymap,
  runScopeHandlers,
  type Command,
  type KeyBinding,
  type Panel,
  type ViewUpdate,
} from "@codemirror/view";

/** Counting stops here ("1000+ matches"): a huge file with a common pattern stays quick. */
export const MAX_COUNTED = 1000;

const PANEL = "kodare-find";

/** Ctrl+H: the find panel with the focus in its replace field; find only in a read-only view. */
export const openReplacePanel: Command = (view) => {
  openSearchPanel(view);
  if (view.state.readOnly) return true;
  const field = view.dom.querySelector<HTMLInputElement>(`.${PANEL} input[name="replace"]`);
  field?.focus();
  field?.select();
  return true;
};

/** The editor keys of T-INV-18 (scope "search-panel": they also work inside the panel). */
export const findKeymap: readonly KeyBinding[] = [
  { key: "Mod-f", run: openSearchPanel, scope: "editor search-panel", preventDefault: true },
  { key: "Mod-h", run: openReplacePanel, scope: "editor search-panel", preventDefault: true },
  { key: "Mod-g", run: gotoLine, scope: "editor search-panel", preventDefault: true },
  {
    key: "F3",
    run: findNext,
    shift: findPrevious,
    scope: "editor search-panel",
    preventDefault: true,
  },
  { key: "Escape", run: closeSearchPanel, scope: "editor search-panel" },
];

/** The matches of `query` (at most MAX_COUNTED) and which one the main selection is, for the panel's status. */
export function matchStatus(state: EditorState, query: SearchQuery): string {
  if (query.search === "") return "";
  if (!query.valid) return "Invalid regular expression";
  const sel = state.selection.main;
  const cursor = query.getCursor(state);
  let count = 0;
  let current = 0;
  for (let m = cursor.next(); !m.done; m = cursor.next()) {
    count++;
    if (m.value.from === sel.from && m.value.to === sel.to) current = count;
    if (count >= MAX_COUNTED) return `${MAX_COUNTED}+ matches`;
  }
  if (count === 0) return "No matches";
  return current ? `${current} of ${count}` : `${count} ${count === 1 ? "match" : "matches"}`;
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

class FindPanel implements Panel {
  dom: HTMLElement;
  top = true;
  private query: SearchQuery;
  private find: HTMLInputElement;
  private replace: HTMLInputElement;
  private caseBox: HTMLInputElement;
  private wordBox: HTMLInputElement;
  private reBox: HTMLInputElement;
  private replaceRow: HTMLElement;
  private status: HTMLElement;

  constructor(private view: EditorView) {
    this.query = getSearchQuery(view.state);
    const text = (name: string, label: string) =>
      el("input", {
        type: "text",
        name,
        class: "cm-textfield",
        "aria-label": label,
        placeholder: label,
        autocomplete: "off",
        spellcheck: "false",
      });
    const button = (label: string, run: () => void, title?: string) => {
      const b = el("button", { type: "button", class: "cm-button" }, label);
      if (title) b.title = title;
      b.addEventListener("click", run);
      return b;
    };
    const box = (name: string, label: string) => {
      const input = el("input", { type: "checkbox", name });
      return [input, el("label", {}, input, label)] as const;
    };
    this.find = text("search", "Find");
    // CodeMirror's openSearchPanel focuses the field marked main-field.
    this.find.setAttribute("main-field", "true");
    this.replace = text("replace", "Replace with");
    const [caseBox, caseLabel] = box("case", "Match case");
    const [wordBox, wordLabel] = box("word", "Whole word");
    const [reBox, reLabel] = box("re", "Regexp");
    this.caseBox = caseBox;
    this.wordBox = wordBox;
    this.reBox = reBox;
    this.status = el("span", { class: `${PANEL}__status`, role: "status" });
    const close = button("×", () => closeSearchPanel(view));
    close.setAttribute("aria-label", "Close find (Escape)");
    close.classList.add(`${PANEL}__close`);
    this.replaceRow = el(
      "div",
      { class: `${PANEL}__row` },
      this.replace,
      button("Replace", () => replaceNext(view), "Replace this match (Enter)"),
      button("Replace all", () => replaceAll(view)),
    );
    this.dom = el(
      "div",
      // data-keeps-focus: a click on the panel's buttons keeps the keyboard here (focusReturn.ts, T-UX-01).
      {
        class: `cm-search ${PANEL}`,
        role: "search",
        "aria-label": "Find in document",
        "data-keeps-focus": "",
      },
      el(
        "div",
        { class: `${PANEL}__row` },
        this.find,
        this.status,
        button("Previous", () => findPrevious(view), "Previous match (Shift+F3, Shift+Enter)"),
        button("Next", () => findNext(view), "Next match (F3, Enter)"),
        close,
      ),
      el("div", { class: `${PANEL}__row` }, caseLabel, wordLabel, reLabel),
      this.replaceRow,
    );
    for (const field of [this.find, this.replace])
      field.addEventListener("input", () => this.commit());
    for (const b of [caseBox, wordBox, reBox]) b.addEventListener("change", () => this.commit());
    this.dom.addEventListener("keydown", (e) => this.keydown(e));
    this.show(this.query);
    this.replaceRow.hidden = view.state.readOnly;
    this.status.textContent = matchStatus(view.state, this.query);
  }

  mount() {
    this.find.focus();
    this.find.select();
  }

  update(u: ViewUpdate) {
    const query = getSearchQuery(u.state);
    const changed = !query.eq(this.query);
    if (changed) this.show(query);
    // A mode switch with the panel open (View ↔ Edit, "Edit anyway") shows or hides replacing.
    if (u.state.readOnly !== u.startState.readOnly) this.replaceRow.hidden = u.state.readOnly;
    if (changed || u.docChanged || u.selectionSet)
      this.status.textContent = matchStatus(u.state, this.query);
  }

  private show(query: SearchQuery) {
    this.query = query;
    this.find.value = query.search;
    this.replace.value = query.replace;
    this.caseBox.checked = query.caseSensitive;
    this.wordBox.checked = query.wholeWord;
    this.reBox.checked = query.regexp;
  }

  private commit() {
    const query = new SearchQuery({
      search: this.find.value,
      replace: this.replace.value,
      caseSensitive: this.caseBox.checked,
      wholeWord: this.wordBox.checked,
      regexp: this.reBox.checked,
    });
    if (query.eq(this.query)) return;
    this.query = query;
    this.view.dispatch({ effects: setSearchQuery.of(query) });
    this.status.textContent = matchStatus(this.view.state, query);
  }

  private keydown(e: KeyboardEvent) {
    if (runScopeHandlers(this.view, e, "search-panel")) e.preventDefault();
    else if (e.key === "Enter" && e.target === this.find) {
      e.preventDefault();
      (e.shiftKey ? findPrevious : findNext)(this.view);
    } else if (e.key === "Enter" && e.target === this.replace) {
      e.preventDefault();
      replaceNext(this.view);
    }
  }
}

const findTheme = EditorView.theme({
  ".cm-panels": {
    backgroundColor: "var(--panel-2)",
    color: "var(--text)",
    fontFamily: "var(--font-ui)",
    fontSize: "12px",
  },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  [`.${PANEL}`]: { display: "flex", flexDirection: "column", gap: "4px", padding: "6px 8px" },
  [`.${PANEL}__row`]: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px" },
  [`.${PANEL}__row[hidden]`]: { display: "none" },
  [`.${PANEL} label`]: { display: "inline-flex", alignItems: "center", gap: "3px" },
  [`.${PANEL}__status`]: { color: "var(--muted)", minWidth: "5em" },
  [`.${PANEL}__close`]: { marginLeft: "auto" },
  ".cm-textfield": {
    flex: "1 1 10em",
    minWidth: "8em",
    font: "inherit",
    fontFamily: "var(--font-mono)",
    color: "var(--text)",
    backgroundColor: "var(--panel)",
    border: "1px solid var(--border)",
    borderRadius: "4px",
    padding: "2px 6px",
  },
  ".cm-textfield:focus": { outline: "1px solid var(--accent)", borderColor: "var(--accent)" },
  ".cm-button, .cm-dialog-close": {
    font: "inherit",
    color: "var(--text)",
    backgroundColor: "var(--panel)",
    backgroundImage: "none",
    border: "1px solid var(--border)",
    borderRadius: "4px",
    padding: "1px 8px",
    cursor: "pointer",
  },
  ".cm-button:focus-visible, .cm-dialog-close:focus-visible": {
    outline: "1px solid var(--accent)",
  },
  // Go to line (Ctrl+G): CodeMirror's dialog in the same look.
  ".cm-dialog": { display: "flex", alignItems: "center", gap: "6px", padding: "6px 8px" },
  ".cm-dialog form": { display: "flex", alignItems: "center", gap: "6px", flex: "1" },
  ".cm-dialog label": { display: "inline-flex", alignItems: "center", gap: "6px", flex: "1" },
  ".cm-dialog .cm-dialog-close": { position: "static" },
  ".cm-searchMatch": {
    backgroundColor: "color-mix(in srgb, var(--warning) 30%, transparent)",
    outline: "1px solid color-mix(in srgb, var(--warning) 60%, transparent)",
  },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "color-mix(in srgb, var(--accent) 45%, transparent)",
  },
});

/** Find, replace and go to line for a CodeView editor (T-INV-18). */
export function findInDocument(): Extension {
  return [
    search({
      top: true,
      createPanel: (view) => new FindPanel(view),
      scrollToMatch: (range) => EditorView.scrollIntoView(range, { y: "center" }),
    }),
    keymap.of(findKeymap),
    // CodeMirror's own words in the go-to-line dialog, in the app's capitalisation.
    EditorState.phrases.of({ go: "Go", close: "Close" }),
    findTheme,
  ];
}
