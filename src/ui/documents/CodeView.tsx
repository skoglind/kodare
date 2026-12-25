import { keyTextFor } from "../../state/shortcuts";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  codeFolding,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  syntaxHighlighting,
} from "@codemirror/language";
import { gotoLine, search, searchKeymap } from "@codemirror/search";
import {
  Annotation,
  Compartment,
  type StateEffect,
  EditorState,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
  rectangularSelection,
  scrollPastEnd,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import type { Theme } from "../../ipc/types";
import { themeStore } from "../appearance";
import type { GoTo } from "../../state/documents";
import { languageOf, positionOf } from "../../state/languages";
import { grammarNow, loadGrammar } from "./grammars";
import { docOf, keptLineBreaks, setBase, writtenText } from "./lineBreaks";
import { inlineBlame, setBlame, type BlameData } from "./blame";
import { scrollReporter } from "./scrollReporter";
import { indentationExtensions, type Indentation } from "./indentation";
import { specialCharsExtension } from "./specialChars";
import { minimap } from "./minimap";
import type { EditorPlace } from "../../state/editorPlace";
import { placeChanged, placeOf, selectionIn, showPlace } from "./editorPlace";

export interface CodeViewProps {
  docId: string;
  name: string;
  text: string;
  editable: boolean;
  lineNumbers: boolean;
  /** 0-based (lines.ts). */
  scrollTop: number;
  goto: GoTo | null;
  focus: boolean;
  /** Per panel, so undo history and the caret survive tab switches. Always the state now shown. */
  cache: EditorCache;
  /** From an earlier session; an editor state in `cache` is newer. */
  place?: EditorPlace;
  /** The selection, the folds or the find panel changed. */
  onPlace?(): void;
  onChange(text: string): void;
  onScroll(top: number): void;
  onGotoDone(): void;
  onFocusDone(): void;
  /** Hands over text not passed on yet, for a reload from disk; null when unmounted. */
  onFlusher?(flush: (() => void) | null): void;
  blame?: BlameData | null;
  onOpenCommit?(hash: string): void;
  wrap?: boolean;
  /** Absent: CodeMirror's 2 spaces. */
  indentation?: Indentation;
  /** In a file indented with spaces (default 4). */
  tabWidth?: number;
  minimap?: boolean;
  /** Null when unmounted. */
  onEditor?(editor: EditorCommands | null): void;
}

export interface EditorCommands {
  /**
   * One undo step of the part that differs; false when nothing changed. Line breaks that only
   * change their kind are not part of it: undo restores the text, and the breaks stay as Format
   * made them.
   */
  transform(change: (text: string) => string): boolean;
}

/**
 * Shared by an editor's listeners across mounts: the latest props, the text last handed to the
 * store, a pending delayed change.
 */
interface Holder {
  props: CodeViewProps;
  synced: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  readOnly: Compartment;
  gutter: Compartment;
  name: Compartment;
  /** The name the state's language and label were made for. */
  madeFor: string;
  /** The language was configured before its grammar had loaded. */
  grammarMissing: boolean;
  dark: Compartment;
  wrap: Compartment;
  indent: Compartment;
  minimap: Compartment;
}

export type EditorCache = Map<string, { state: EditorState; holder: Holder; place(): EditorPlace }>;
const remember = (holder: Holder, state: EditorState) =>
  holder.props.cache.set(holder.props.docId, { state, holder, place: () => placeOf(state) });

// CodeMirror puts these into CSS classes, so `var()` works.
const highlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.operatorKeyword],
    color: "var(--syn-keyword)",
  },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--syn-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--syn-number)" },
  // ≥ 4.5:1 on the panel background.
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: "var(--syn-comment)",
    fontStyle: "italic",
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: "var(--syn-function)",
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "var(--syn-type)" },
  { tag: [tags.propertyName, tags.attributeName], color: "var(--syn-property)" },
  { tag: [tags.heading], color: "var(--syn-function)", fontWeight: "bold" },
  { tag: [tags.link, tags.url], color: "var(--syn-property)", textDecoration: "underline" },
  { tag: [tags.emphasis], fontStyle: "italic" },
  { tag: [tags.strong], fontWeight: "bold" },
  { tag: [tags.meta, tags.processingInstruction], color: "var(--syn-meta)" },
  { tag: [tags.tagName], color: "var(--syn-keyword)" },
  { tag: [tags.attributeValue], color: "var(--syn-string)" },
  { tag: [tags.standard(tags.variableName)], color: "var(--syn-function)" },
  { tag: [tags.inserted], color: "var(--syn-string)" },
  { tag: [tags.deleted], color: "var(--syn-number)" },
  { tag: [tags.changed], color: "var(--syn-type)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "var(--panel)" },
  // CSS variables on <html> (ui/appearance.ts); lines are 18/13 of the text size.
  ".cm-scroller": {
    fontFamily: "var(--font-mono)",
    fontSize: "var(--size-m)",
    lineHeight: "1.385",
  },
  ".cm-content": { caretColor: "var(--text)" },
  ".cm-gutters": {
    backgroundColor: "var(--panel)",
    color: "var(--muted)",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
  ".cm-panels": {
    backgroundColor: "var(--panel-2)",
    color: "var(--text)",
    font: "var(--size-s) var(--font-ui)",
    borderColor: "var(--border)",
  },
  ".cm-panel.cm-search, .cm-panel.cm-dialog": {
    padding: "4px 32px 4px 6px",
    "& label": { fontSize: "inherit" },
    "& input, & button, & label": { margin: "0" },
    "& [name=close], & .cm-dialog-close": {
      top: "4px",
      right: "6px",
      width: "var(--control-height)",
      height: "var(--control-height)",
      borderRadius: "var(--radius)",
      color: "var(--muted)",
    },
  },
  // A field fills its row beside its buttons, so the choices and Replace each start a row.
  ".cm-search": {
    display: "flex",
    flexWrap: "wrap",
    gap: "4px 6px",
    "& br": { display: "none" },
    "& .cm-textfield": { flex: "1 1 calc(100% - 170px)" },
    "& label": { display: "flex", alignItems: "center", gap: "4px", paddingRight: "6px" },
  },
  ".cm-textfield, .cm-button": {
    height: "var(--control-height)",
    padding: "0 8px",
    borderRadius: "var(--radius)",
    font: "inherit",
  },
  ".cm-textfield": {
    width: "80px",
    color: "var(--text)",
    backgroundColor: "var(--panel)",
    border: "1px solid var(--control-border)",
  },
  ".cm-textfield:focus": { outline: "1px solid var(--accent)", outlineOffset: "-1px" },
  // CodeMirror's own buttons, which cannot be ui/common/Button: the look of controls.css.
  ".cm-button": { border: "0", background: "var(--button-fill)" },
  ".cm-panel button:hover": { background: "var(--button-fill-hover)" },
  ".cm-panel button:active": { background: "var(--button-fill-active)" },
  ".cm-searchMatch": { backgroundColor: "color-mix(in srgb, var(--warning) 30%, transparent)" },
  ".cm-searchMatch.cm-searchMatch-selected": {
    backgroundColor: "color-mix(in srgb, var(--accent) 45%, transparent)",
  },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--accent) 35%, transparent)",
  },
  "&.cm-focused": { outline: "1px solid var(--accent)", outlineOffset: "-1px" },
  "&.cm-focused .cm-matchingBracket": {
    backgroundColor: "color-mix(in srgb, var(--accent) 25%, transparent)",
    outline: "1px solid color-mix(in srgb, var(--accent) 60%, transparent)",
  },
  "&.cm-focused .cm-nonmatchingBracket": {
    backgroundColor: "transparent",
    color: "var(--danger)",
    textDecoration: "underline wavy var(--danger)",
  },
  ".cm-specialChar": { color: "var(--danger)", fontWeight: "bold" },
  ".cm-foldGutter .cm-gutterElement": {
    color: "var(--muted)",
    cursor: "pointer",
    padding: "0 4px",
  },
  ".cm-foldGutter .cm-gutterElement:hover": { color: "var(--text)" },
  ".cm-foldPlaceholder": {
    backgroundColor: "var(--panel-2)",
    border: "1px solid var(--border)",
    color: "var(--muted)",
    padding: "0 4px",
  },
});

const phrases = EditorState.phrases.of({
  next: "Next",
  previous: "Previous",
  all: "All",
  "match case": "Match case",
  regexp: "Regexp",
  "by word": "By word",
  replace: "Replace",
  "replace all": "Replace all",
  close: "Close",
  go: "Go",
});

const darkFlagOf = (theme: Theme) => EditorView.darkTheme.of(theme === "dark");

/** Texts above this size reach the store with a short delay instead of on every keystroke. */
const LARGE = 256 * 1024;
const CHANGE_DELAY_MS = 150;

/** The text came from the store: it is not handed back. */
const fromStore = Annotation.define<boolean>();

const readOnlyOf = (editable: boolean): Extension => [
  EditorState.readOnly.of(!editable),
  editable
    ? [
        keymap.of([indentWithTab]),
        indentOnInput(),
        EditorView.contentAttributes.of({
          "aria-description": "Tab indents. Escape, then Tab, leaves the editor.",
        }),
      ]
    : [],
];
const wrapOf = (wrap: boolean | undefined): Extension => (wrap ? EditorView.lineWrapping : []);
const minimapOf = (on: boolean | undefined): Extension => (on ? minimap() : []);
const indentOf = (p: CodeViewProps): Extension =>
  p.indentation ? indentationExtensions(p.indentation, p.tabWidth) : [];
const indentKey = (p: CodeViewProps): string =>
  p.indentation ? `${p.indentation.kind}:${p.indentation.width}:${p.tabWidth ?? ""}` : "";
/** Characters; files over 5 MiB are read-only. */
const PLAIN_CHARS = 5 * 1024 * 1024;
/**
 * A line this long (minified code) is drawn whole, and a grammar parses about a megabyte a second.
 */
const PLAIN_LINE = 200_000;

function plainText(text: string): boolean {
  if (text.length > PLAIN_CHARS) return true;
  if (text.length <= PLAIN_LINE) return false;
  for (let start = 0; ;) {
    const end = text.indexOf("\n", start);
    if ((end === -1 ? text.length : end) - start > PLAIN_LINE) return true;
    if (end === -1) return false;
    start = end + 1;
  }
}

function nameExtensions(holder: Holder): Extension {
  const { name, text } = holder.props;
  const key = plainText(text) ? null : languageOf(name, text);
  const grammar = key ? grammarNow(key) : undefined;
  holder.grammarMissing = key !== null && !grammar;
  return [grammar ?? [], EditorView.contentAttributes.of({ "aria-label": `Contents of ${name}` })];
}
const gutterOf = (shown: boolean): Extension =>
  shown ? [lineNumbers(), foldGutter({ markerDOM: foldMarker })] : [];

function foldMarker(open: boolean): HTMLElement {
  const span = document.createElement("span");
  span.textContent = open ? "⌄" : "›";
  span.title = open
    ? keyTextFor("Fold (Mod+Shift+[)", "Fold (Mod+Alt+[)")
    : keyTextFor("Unfold (Mod+Shift+])", "Unfold (Mod+Alt+])");
  span.setAttribute("aria-hidden", "true");
  return span;
}

/** Null when they are equal. Both use "\n" line breaks, as the editor's positions do. */
function changeBetween(a: string, b: string): { from: number; to: number; insert: string } | null {
  if (a === b) return null;
  let start = 0;
  const shorter = Math.min(a.length, b.length);
  while (start < shorter && a.charCodeAt(start) === b.charCodeAt(start)) start++;
  let end = 0;
  while (
    end < shorter - start &&
    a.charCodeAt(a.length - 1 - end) === b.charCodeAt(b.length - 1 - end)
  )
    end++;
  return { from: start, to: a.length - end, insert: b.slice(start, b.length - end) };
}

function flush(holder: Holder, state: EditorState) {
  clearTimeout(holder.timer);
  holder.timer = undefined;
  holder.synced = writtenText(state);
  holder.props.onChange(holder.synced);
}

function createState(holder: Holder): EditorState {
  const p = holder.props;
  // The caret goes there too: focusing the editor scrolls to it, which would jump back to the top.
  const doc = docOf(p.text);
  const caret = doc.line(Math.min(Math.max(0, p.scrollTop), doc.lines - 1) + 1).from;
  return EditorState.create({
    doc,
    selection: p.place ? selectionIn(doc, p.place.sel) : { anchor: caret },
    extensions: [
      holder.gutter.of(gutterOf(p.lineNumbers)),
      codeFolding(),
      history(),
      keptLineBreaks(p.text),
      drawSelection(),
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      bracketMatching(),
      specialCharsExtension(),
      inlineBlame(Date.now, (hash) => holder.props.onOpenCommit?.(hash)),
      search({ top: true }),
      phrases,
      // `false` passes the key on, so the panel saves; pending text is handed over first.
      keymap.of([
        { key: "Mod-s", run: (v) => (holder.timer && flush(holder, v.state), false) },
        { key: "Mod-g", run: gotoLine, preventDefault: true },
        ...searchKeymap,
        ...defaultKeymap,
        ...historyKeymap,
        ...foldKeymap,
      ]),
      holder.name.of(nameExtensions(holder)),
      syntaxHighlighting(highlight),
      theme,
      holder.dark.of(darkFlagOf(themeStore.getState().theme)),
      holder.wrap.of(wrapOf(p.wrap)),
      holder.indent.of(indentOf(p)),
      scrollPastEnd(),
      holder.minimap.of(minimapOf(p.minimap)),
      // Read-only stays focusable and selectable: only the readOnly facet, never editable=false.
      holder.readOnly.of(readOnlyOf(p.editable)),
      EditorView.updateListener.of((u) => {
        if (placeChanged(u)) {
          remember(holder, u.state);
          holder.props.onPlace?.();
        }
        if (!u.docChanged) return;
        if (u.transactions.every((t) => t.annotation(fromStore))) {
          holder.synced = writtenText(u.state);
          return;
        }
        if (u.state.doc.length > LARGE) {
          clearTimeout(holder.timer);
          holder.timer = setTimeout(() => flush(holder, u.view.state), CHANGE_DELAY_MS);
        } else flush(holder, u.state);
      }),
      EditorView.domEventHandlers({
        blur: (_, v) => {
          if (holder.timer) flush(holder, v.state);
        },
      }),
    ],
  });
}

export function CodeView(props: CodeViewProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const holderRef = useRef<Holder | null>(null);

  useLayoutEffect(() => {
    const cached = props.cache.get(props.docId);
    let holder = cached?.holder;
    let state = cached?.state;
    // A kept state is reused only while it still shows what the store has, line breaks included.
    const made = !holder || !state || writtenText(state) !== props.text;
    if (!holder || !state || made) {
      holder = {
        props,
        synced: props.text,
        timer: undefined,
        readOnly: new Compartment(),
        gutter: new Compartment(),
        name: new Compartment(),
        madeFor: props.name,
        grammarMissing: false,
        dark: new Compartment(),
        wrap: new Compartment(),
        indent: new Compartment(),
        minimap: new Compartment(),
      };
      state = createState(holder);
    }
    holder.props = props;
    holderRef.current = holder;
    const h = holder;

    const line = Math.min(Math.max(0, props.scrollTop), state.doc.lines - 1);
    const v = new EditorView({
      parent: host.current!,
      state,
      // Without the default margin: with it the line above is at the top, and is the one kept. The
      // first line is left alone: it has the padding above it.
      scrollTo:
        line > 0
          ? EditorView.scrollIntoView(state.doc.line(line + 1).from, { y: "start", yMargin: 0 })
          : undefined,
    });
    // WebKitGTK reads a focusable box without a role as one text, line numbers included, and ends the page when a
    // screen reader asks for its style. The text field in it keeps the focus.
    v.scrollDOM.removeAttribute("tabindex");
    view.current = v;
    if (made && props.place) showPlace(v, props.place);
    // Language and label only after a rename or when the grammar was still loading: a reconfigure
    // re-parses.
    const renamed = h.madeFor !== props.name;
    h.madeFor = props.name;
    v.dispatch({
      effects: [
        h.readOnly.reconfigure(readOnlyOf(props.editable)),
        h.gutter.reconfigure(gutterOf(props.lineNumbers)),
        ...(renamed || h.grammarMissing ? [h.name.reconfigure(nameExtensions(h))] : []),
        // A kept state may have been made in the other theme.
        h.dark.reconfigure(darkFlagOf(themeStore.getState().theme)),
        h.wrap.reconfigure(wrapOf(props.wrap)),
        h.indent.reconfigure(indentOf(props)),
        h.minimap.reconfigure(minimapOf(props.minimap)),
        setBlame.of(props.blame ?? null),
      ],
    });

    // The text is plain until the grammar arrives, then highlighted in place.
    let mounted = true;
    const missing = h.grammarMissing ? languageOf(props.name, props.text) : null;
    if (missing) {
      const name = props.name;
      loadGrammar(missing).then(
        () => {
          if (mounted && h.madeFor === name && h.grammarMissing)
            v.dispatch({ effects: h.name.reconfigure(nameExtensions(h)) });
        },
        () => undefined, // its chunk did not load: the text stays plain
      );
    }

    const reporter = scrollReporter(
      () =>
        // One pixel down: the scroll position is rounded, and could end just inside the line above.
        v.state.doc.lineAt(
          v.lineBlockAtHeight(v.scrollDOM.scrollTop + 1 - v.documentPadding.top).from,
        ).number - 1,
      (top) => h.props.onScroll(top),
      line,
    );
    const onScroll = () => reporter.onScroll();
    v.scrollDOM.addEventListener("scroll", onScroll);
    const registered = props.onFlusher;
    registered?.(() => {
      if (h.timer) flush(h, v.state);
    });
    const editor = props.onEditor;
    editor?.({
      transform(changeOf) {
        if (h.timer) flush(h, v.state);
        const before = writtenText(v.state);
        const text = changeOf(before);
        if (text === before) return false;
        const change = changeBetween(v.state.doc.toString(), text.replace(/\r\n?/g, "\n"));
        if (change) v.dispatch({ changes: change, userEvent: "input.format" });
        // Breaks that differ only in kind: the text becomes the base whose breaks are kept.
        if (writtenText(v.state) !== text) {
          v.dispatch({ effects: setBase.of(text) });
          flush(h, v.state);
        }
        return true;
      },
    });
    return () => {
      mounted = false;
      registered?.(null);
      editor?.(null);
      if (h.timer) flush(h, v.state);
      reporter.dispose();
      v.scrollDOM.removeEventListener("scroll", onScroll);
      remember(h, v.state);
      v.destroy();
      view.current = null;
    };
    // One editor per mounted document (DocumentView is keyed by the tab); later props arrive
    // through the holder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (holderRef.current) holderRef.current.props = props;
  });

  // Mode switches keep the editor and its history.
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    if (!v || !h) return;
    v.dispatch({
      effects: [
        h.readOnly.reconfigure(readOnlyOf(props.editable)),
        h.gutter.reconfigure(gutterOf(props.lineNumbers)),
      ],
    });
  }, [props.editable, props.lineNumbers]);

  const indentNow = indentKey(props);
  const shown = useRef({ wrap: props.wrap, indent: indentNow });
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    const before = shown.current;
    if (!v || !h || (before.wrap === props.wrap && before.indent === indentNow)) return;
    shown.current = { wrap: props.wrap, indent: indentNow };
    v.dispatch({
      effects: [
        ...(before.wrap !== props.wrap ? [h.wrap.reconfigure(wrapOf(props.wrap))] : []),
        ...(before.indent !== indentNow ? [h.indent.reconfigure(indentOf(h.props))] : []),
      ],
    });
    // `props` is read through the holder.
  }, [props.wrap, indentNow]); // eslint-disable-line react-hooks/exhaustive-deps

  const useWhenChanged = <T,>(value: T, apply: (h: Holder, value: T) => StateEffect<unknown>) => {
    const shown = useRef(value);
    useEffect(() => {
      const v = view.current;
      const h = holderRef.current;
      if (!v || !h || shown.current === value) return;
      shown.current = value;
      v.dispatch({ effects: apply(h, value) });
      // `apply` is a new closure each render.
    }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  };
  useWhenChanged(props.minimap, (h, on) => h.minimap.reconfigure(minimapOf(on)));
  useWhenChanged(props.blame, (_, blame) => setBlame.of(blame ?? null));

  const theme = useStore(themeStore, (s) => s.theme);
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    if (v && h) v.dispatch({ effects: h.dark.reconfigure(darkFlagOf(theme)) });
  }, [theme]);

  // Text replaced from outside: follow it unless it is what the editor wrote.
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    if (!v || !h || props.text === h.synced) return;
    h.synced = props.text;
    // The file may have changed only its line breaks.
    const change = changeBetween(v.state.doc.toString(), props.text.replace(/\r\n?/g, "\n"));
    if (!change) v.dispatch({ effects: setBase.of(props.text) });
    else {
      // Only the part that differs is replaced, so the caret, the scroll position and the undo
      // history elsewhere stay; the reload itself is not an undo step.
      const top = v.scrollDOM.scrollTop;
      v.dispatch({
        changes: change,
        effects: setBase.of(props.text),
        annotations: [fromStore.of(true), Transaction.addToHistory.of(false)],
      });
      v.scrollDOM.scrollTop = top;
      v.requestMeasure({ read: () => null, write: () => (v.scrollDOM.scrollTop = top) });
    }
  }, [props.text]);
  useEffect(() => {
    const v = view.current;
    if (!v || !props.goto) return;
    const doc = v.state.doc;
    const { anchor, head } = positionOf(
      (n) =>
        n >= 1 && n <= doc.lines ? { from: doc.line(n).from, length: doc.line(n).length } : null,
      doc.lines,
      props.goto.line,
      props.goto.range,
    );
    v.dispatch({
      selection: { anchor, head },
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    });
    v.focus();
    props.onGotoDone();
    // Only on a new request; `onGotoDone` is a new closure each render.
  }, [props.goto]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!props.focus) return;
    view.current?.focus();
    props.onFocusDone();
    // Only on a new request; `onFocusDone` is a new closure each render.
  }, [props.focus]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={host}
      className="documents__code"
      data-language={languageOf(props.name, props.text) ?? "plain"}
    />
  );
}
