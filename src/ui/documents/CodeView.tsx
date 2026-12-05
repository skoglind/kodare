// Text documents in CodeMirror 6 (ADR-0001; REQ-DOC-08, -12, -16, -17; AC-M3-18, -19 edit/raw, -23, -44): syntax
// highlighting by file type, line numbers, read-only View / Raw and editable Edit, the file's own line separator,
// the scroll position and undo history per tab, "go to line" with a selected range; find, replace and go to line
// inside the editor (findPanel.ts, T-INV-18).
//
// Line breaks (F-T-M3-08-01): CodeMirror splits on \r\n, \r and \n as usual, so pasted text of any style becomes
// proper lines; the text handed to the store keeps every untouched line's own break and gives new lines the file's
// dominant one (lineBreaks.ts; T-INV-15, BUG-01: mixed and CR-only files are not rewritten).
//
// Editing basics (T-INV-61; DOC-02, -04, -05, SEC-16; D-197): Tab / Shift+Tab indent and outdent in Edit (Escape then
// Tab leaves the editor, CodeMirror's keyboard escape hatch; read-only views keep Tab for moving the focus), with the
// file's own indentation (indentation.ts) and re-indenting as a closing bracket is typed; a Wrap switch (`wrap`);
// bracket matching, several cursors (Ctrl+click, Ctrl+Alt+Up / Down, Ctrl+D, Alt+drag for a column), folding (markers
// beside the line numbers, Ctrl+Shift+[ / ]) and hidden characters marked (specialChars.ts) in every text view.
//
// Scrolling past the end (TASK-000097): View and Edit scroll on past the last line by about a view's height, as
// Sublime Text's `scroll_past_end` (`scrollPastEnd`, the setting `documents.scrollPastEnd`).
//
// The minimap (TASK-000096, minimap.ts): an overview of the whole text at the right edge (`minimap`; the Documents
// window's View and Edit, the setting `documents.minimap`).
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
import { selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import {
  Annotation,
  Compartment,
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
import { lookStore, themeStore } from "../appearance";
import type { GoTo } from "../../state/documents";
import { languageOf, positionOf } from "./languages";
import { grammarNow, loadGrammar } from "./grammars";
import { docOf, keptLineBreaks, setBase, writtenText } from "./lineBreaks";
import { inlineBlame, setBlame, type BlameData } from "./blame";
import { scrollReporter } from "./scrollReporter";
import { findInDocument } from "./findPanel";
import { indentationExtensions, type Indentation } from "./indentation";
import { specialCharsExtension } from "./specialChars";
import { minimap } from "./minimap";

export interface CodeViewProps {
  /** Identifies the document (the editor state is kept per document while its tab is open). */
  docId: string;
  /** The file name (language) and the accessible label. */
  name: string;
  text: string;
  editable: boolean;
  lineNumbers: boolean;
  /** The first visible line, 0-based (lines.ts: the same in every mode and for CRLF files). */
  scrollTop: number;
  goto: GoTo | null;
  /** Take the keyboard focus now. */
  focus: boolean;
  /** Kept editor states (per panel), so undo history and the caret survive tab switches (F-T-M3-08-05). */
  cache: EditorCache;
  onChange(text: string): void;
  onScroll(top: number): void;
  onGotoDone(): void;
  onFocusDone(): void;
  /** Receives how to hand over text not passed on yet (null when unmounted), for a reload from disk (F-T-M4-04-09). */
  onFlusher?(flush: (() => void) | null): void;
  /** Git blame of the file, shown on the caret's line (D-097); null or absent shows none. */
  blame?: BlameData | null;
  /** Opens a commit (a click on the blame, Ctrl+Alt+B; T-INV-35, WA-08). */
  onOpenCommit?(hash: string): void;
  /** Long lines wrap at the panel's edge (DOC-04); absent: they scroll sideways. */
  wrap?: boolean;
  /** How Tab, Enter and re-indenting indent (indentation.ts); absent: CodeMirror's 2 spaces. */
  indentation?: Indentation;
  /** `documents.tabWidth`: how wide a tab is shown in a file indented with spaces (default 4). */
  tabWidth?: number;
  /** `documents.scrollPastEnd`: the last line can be scrolled up to the top (TASK-000097); absent: it cannot. */
  scrollPastEnd?: boolean;
  /** The minimap at the right edge (TASK-000096, `documents.minimap` in the Documents window); absent: none. */
  minimap?: boolean;
  /** Receives what the view can do to the text as the user would (null when unmounted): the Format button (T-INV-77). */
  onEditor?(editor: EditorCommands | null): void;
}

/** Changes made to the editor's text as if typed: one undo step. */
export interface EditorCommands {
  /**
   * Replaces the text (line breaks included) by `change` of it — the editor's latest text, pending changes included —
   * in one undoable change of the part that differs (T-INV-77: Format); false when nothing changed. Line breaks that
   * only change their kind (`end_of_line`) are not part of the undo step: undo restores the text, and the breaks stay
   * as Format made them.
   */
  transform(change: (text: string) => string): boolean;
}

/** What an editor's listeners share across mounts: the latest props, the text last handed to the store, a pending
 * delayed change and the compartments for mode switches. */
interface Holder {
  props: CodeViewProps;
  synced: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  readOnly: Compartment;
  gutter: Compartment;
  /** Language and accessible name follow the file name (a rename keeps the editor state, F-M3-A-04). */
  name: Compartment;
  /** The name the state's language and label were made for. */
  madeFor: string;
  /** The language was configured before its grammar had loaded (grammars.ts): it is configured when it arrives. */
  grammarMissing: boolean;
  /** Light or dark for CodeMirror's own parts (panels, tooltips), following the window's theme (T-THEME-d). */
  dark: Compartment;
  /** Line wrapping (DOC-04). */
  wrap: Compartment;
  /** Indent unit and tab size (DOC-02). */
  indent: Compartment;
  /** Scrolling past the last line (TASK-000097). */
  pastEnd: Compartment;
  /** The minimap (TASK-000096). */
  minimap: Compartment;
}

/** One kept editor per document: its state and its holder. */
export type EditorCache = Map<string, { state: EditorState; holder: Holder }>;

// Colours are theme tokens (T-THEME-a, TH-01): CodeMirror puts them into CSS classes, so `var()` works.
const highlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.operatorKeyword],
    color: "var(--syn-keyword)",
  },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--syn-string)" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "var(--syn-number)" },
  // ≥ 4.5:1 on the panel background (F-T-M3-08-08).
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
  // Markup, built-ins and patches (T-INV-62): HTML / XML tags, Go's `len`, diff lines.
  { tag: [tags.tagName], color: "var(--syn-keyword)" },
  { tag: [tags.attributeValue], color: "var(--syn-string)" },
  { tag: [tags.standard(tags.variableName)], color: "var(--syn-function)" },
  { tag: [tags.inserted], color: "var(--syn-string)" },
  { tag: [tags.deleted], color: "var(--syn-number)" },
  { tag: [tags.changed], color: "var(--syn-type)" },
]);

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--text)", backgroundColor: "var(--panel)" },
  // The editor font of the settings (T-INV-73, DOC-06): CSS variables on <html> (ui/appearance.ts), Kodare's monospace
  // font at 13 px without them; lines 18/13 of the text size, as before.
  ".cm-scroller": {
    fontFamily: "var(--font-editor, var(--font-mono))",
    fontSize: "var(--font-editor-size, 13px)",
    lineHeight: "1.385",
  },
  ".cm-content": { caretColor: "var(--text)" },
  ".cm-gutters": {
    backgroundColor: "var(--panel)",
    color: "var(--muted)",
    borderRight: "1px solid var(--border)",
  },
  ".cm-activeLine": { backgroundColor: "var(--hover)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
  "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "color-mix(in srgb, var(--accent) 35%, transparent)",
  },
  "&.cm-focused": { outline: "1px solid var(--accent)", outlineOffset: "-1px" },
  // T-INV-61: the bracket matching the caret's, a bracket without a partner, hidden characters (SEC-16), folding.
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

/** CodeMirror's light/dark flag for `theme` (T-THEME-d, TH-04): its own panels and tooltips pick their base colours
 * by it; the colours above are tokens and switch by themselves. */
export const darkFlagOf = (theme: Theme) => EditorView.darkTheme.of(theme === "dark");

/** Texts above this size reach the store with a short delay instead of on every keystroke (F-T-M3-08-06). */
const LARGE = 256 * 1024;
const CHANGE_DELAY_MS = 150;

/** Marks a change that came from the store (text replaced from outside): it is not handed back (F-T-M3-10-02). */
const fromStore = Annotation.define<boolean>();

/** Read-only, or editable with Tab indenting and re-indenting as a line's closing bracket is typed (D-197). */
const readOnlyOf = (editable: boolean): Extension => [
  EditorState.readOnly.of(!editable),
  editable ? [keymap.of([indentWithTab]), indentOnInput()] : [],
];
const wrapOf = (wrap: boolean | undefined): Extension => (wrap ? EditorView.lineWrapping : []);
const pastEndOf = (on: boolean | undefined): Extension => (on ? scrollPastEnd() : []);
const minimapOf = (on: boolean | undefined): Extension => (on ? minimap() : []);
const indentOf = (p: CodeViewProps): Extension =>
  p.indentation ? indentationExtensions(p.indentation, p.tabWidth) : [];
/** What `indentOf` depends on, to tell a change. */
const indentKey = (p: CodeViewProps): string =>
  p.indentation ? `${p.indentation.kind}:${p.indentation.width}:${p.tabWidth ?? ""}` : "";
/** Text over this many characters is shown without highlighting (T-INV-71, STAB-20): files over 5 MiB, read-only. */
const PLAIN_CHARS = 5 * 1024 * 1024;
/** A line over this many characters (minified code) is shown without highlighting: it is drawn whole, and a grammar
 * parses about a megabyte a second (measured: .kodare/workspace/quality/memory-startup-2026-11-30.md). */
const PLAIN_LINE = 200_000;

/** Whether `text` is too large, or has too long a line, for syntax highlighting (T-INV-71, STAB-20). */
export function plainText(text: string): boolean {
  if (text.length > PLAIN_CHARS) return true;
  if (text.length <= PLAIN_LINE) return false;
  for (let start = 0; ;) {
    const end = text.indexOf("\n", start);
    if ((end === -1 ? text.length : end) - start > PLAIN_LINE) return true;
    if (end === -1) return false;
    start = end + 1;
  }
}

/** The language and accessible name for the holder's file; a grammar still loading is noted (`grammarMissing`). A
 * text too large for highlighting gets none (`plainText`). */
function nameExtensions(holder: Holder): Extension {
  const { name, text } = holder.props;
  const key = plainText(text) ? null : languageOf(name, text);
  const grammar = key ? grammarNow(key) : undefined;
  holder.grammarMissing = key !== null && !grammar;
  return [grammar ?? [], EditorView.contentAttributes.of({ "aria-label": `Contents of ${name}` })];
}
/** Line numbers with the fold markers beside them (Edit and View; not the formatted JavaScript View, TASK-000101). */
const gutterOf = (shown: boolean): Extension =>
  shown ? [lineNumbers(), foldGutter({ markerDOM: foldMarker })] : [];

/** A fold marker, its meaning and keys as tooltip (the keys fold where the caret is: Ctrl+Shift+[ / ]). */
function foldMarker(open: boolean): HTMLElement {
  const span = document.createElement("span");
  span.textContent = open ? "⌄" : "›";
  span.title = open ? "Fold (Ctrl+Shift+[)" : "Unfold (Ctrl+Shift+])";
  span.setAttribute("aria-hidden", "true");
  return span;
}

/**
 * The single change that turns `a` into `b` (their common start and end kept), or null when they are equal. Both use
 * "\n" line breaks, as the editor's positions do.
 */
export function changeBetween(
  a: string,
  b: string,
): { from: number; to: number; insert: string } | null {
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

/** Hands pending text to the store. */
function flush(holder: Holder, state: EditorState) {
  clearTimeout(holder.timer);
  holder.timer = undefined;
  holder.synced = writtenText(state);
  holder.props.onChange(holder.synced);
}

function createState(holder: Holder): EditorState {
  const p = holder.props;
  // A restored scroll position also places the caret there: focusing the editor scrolls to the caret, which would
  // otherwise jump back to the top (AC-M3-27).
  const doc = docOf(p.text);
  const caret = doc.line(Math.min(Math.max(0, p.scrollTop), doc.lines - 1) + 1).from;
  return EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: [
      holder.gutter.of(gutterOf(p.lineNumbers)),
      codeFolding(),
      history(),
      keptLineBreaks(p.text),
      drawSelection(),
      // Several cursors: Ctrl+click adds one, Alt+drag selects a column (a crosshair while Alt is held).
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      highlightActiveLine(),
      bracketMatching(),
      specialCharsExtension(),
      // A click on the blame, or Ctrl+Alt+B, opens the line's commit (T-INV-35, WA-08).
      inlineBlame(Date.now, (hash) => holder.props.onOpenCommit?.(hash)),
      // Ctrl+F / Ctrl+H / Ctrl+G / F3 (T-INV-18): before the default keymap, so Escape closes the panel first.
      findInDocument(),
      // Ctrl+S: hand over pending text first, then let the panel save (`false` passes the key on). Nothing is
      // pending in a read-only view, so nothing is handed over (F-T-M3-10-01).
      keymap.of([
        { key: "Mod-s", run: (v) => (holder.timer && flush(holder, v.state), false) },
        ...defaultKeymap,
        ...historyKeymap,
        ...foldKeymap,
        // The next occurrence of the selection (or the word at the caret) as one more cursor; all of them.
        { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
        { key: "Mod-Shift-l", run: selectSelectionMatches, preventDefault: true },
      ]),
      holder.name.of(nameExtensions(holder)),
      syntaxHighlighting(highlight),
      theme,
      holder.dark.of(darkFlagOf(themeStore.getState().theme)),
      holder.wrap.of(wrapOf(p.wrap)),
      holder.indent.of(indentOf(p)),
      holder.pastEnd.of(pastEndOf(p.scrollPastEnd)),
      holder.minimap.of(minimapOf(p.minimap)),
      // Read-only stays focusable and selectable (F-T-M3-08-03): only the readOnly facet, never editable=false.
      holder.readOnly.of(readOnlyOf(p.editable)),
      EditorView.updateListener.of((u) => {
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
    // A kept state is reused only while it still shows what the store has (line breaks included, T-INV-15).
    if (!holder || !state || writtenText(state) !== props.text) {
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
        pastEnd: new Compartment(),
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
      // Restore the first visible line, measured by CodeMirror (F-T-M3-08-02, F-M3-Q-01).
      scrollTo: EditorView.scrollIntoView(state.doc.line(line + 1).from, { y: "start" }),
    });
    view.current = v;
    // The current mode on a kept state; language and label only after a rename or when the grammar was still loading
    // (a reconfigure re-parses).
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
        h.pastEnd.reconfigure(pastEndOf(props.scrollPastEnd)),
        h.minimap.reconfigure(minimapOf(props.minimap)),
        setBlame.of(props.blame ?? null),
      ],
    });

    // A grammar loaded on first use (T-INV-62): the text is plain until it arrives, then highlighted in place.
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

    // The first visible line, reported a moment after scrolling stops (scrollReporter.ts).
    const reporter = scrollReporter(
      () =>
        v.state.doc.lineAt(v.lineBlockAtHeight(v.scrollDOM.scrollTop - v.documentPadding.top).from)
          .number - 1,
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
        // Breaks that differ only in kind: the text becomes the base whose breaks are kept, then the store has it.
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
      props.cache.set(props.docId, { state: v.state, holder: h });
      v.destroy();
      view.current = null;
    };
    // One editor per mounted document (DocumentView is keyed by the tab); later props arrive through the holder.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The listeners read the latest callbacks.
  useEffect(() => {
    if (holderRef.current) holderRef.current.props = props;
  });

  // Mode switches keep the editor (and its history): read-only and line numbers are reconfigured.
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

  // The Wrap switch (DOC-04); the indentation (found again after an edit, `documents.tabWidth` changed; DOC-02).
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
  }, [props.wrap, indentNow]); // eslint-disable-line react-hooks/exhaustive-deps

  // `documents.scrollPastEnd` changed (TASK-000097): open editors follow at once.
  const pastEndShown = useRef(props.scrollPastEnd);
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    if (!v || !h || pastEndShown.current === props.scrollPastEnd) return;
    pastEndShown.current = props.scrollPastEnd;
    v.dispatch({ effects: h.pastEnd.reconfigure(pastEndOf(props.scrollPastEnd)) });
  }, [props.scrollPastEnd]);

  // The minimap switched on or off (TASK-000096, `documents.minimap`): open editors follow at once.
  const minimapShown = useRef(props.minimap);
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    if (!v || !h || minimapShown.current === props.minimap) return;
    minimapShown.current = props.minimap;
    v.dispatch({ effects: h.minimap.reconfigure(minimapOf(props.minimap)) });
  }, [props.minimap]);

  // The window's theme switched (T-THEME-d): CodeMirror's light/dark flag follows without a new editor.
  const theme = useStore(themeStore, (s) => s.theme);
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    if (v && h) v.dispatch({ effects: h.dark.reconfigure(darkFlagOf(theme)) });
  }, [theme]);

  // The editor font changed (T-INV-73): the CSS variables have it already; CodeMirror measures its lines again.
  const font = useStore(lookStore, (s) => s.look.editor);
  const fontShown = useRef(font);
  useEffect(() => {
    const shown = fontShown.current;
    if (shown.fontFamily === font.fontFamily && shown.fontSize === font.fontSize) return;
    fontShown.current = font;
    view.current?.requestMeasure();
  }, [font]);

  // A new blame (D-097); the editor moves it along with later edits.
  const blameShown = useRef(props.blame);
  useEffect(() => {
    if (blameShown.current === props.blame) return;
    blameShown.current = props.blame;
    view.current?.dispatch({ effects: setBlame.of(props.blame ?? null) });
  }, [props.blame]);

  // Text replaced from outside (saved elsewhere, reloaded): follow it unless it is what the editor wrote.
  useEffect(() => {
    const v = view.current;
    const h = holderRef.current;
    if (!v || !h || props.text === h.synced) return;
    h.synced = props.text;
    // The text becomes the base whose line breaks are kept; the file may have changed only its breaks (F-T-M4-04-10).
    const change = changeBetween(v.state.doc.toString(), props.text.replace(/\r\n?/g, "\n"));
    if (!change) v.dispatch({ effects: setBase.of(props.text) });
    else {
      // Reloaded from disk (AC-M4-03): only the part that differs is replaced, so the caret, the scroll position and
      // the undo history elsewhere stay where they belong (F-T-M4-04-02); the reload itself is not an undo step.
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
  // Go to a line, selecting the range, and scroll it into view (REQ-DOC-17).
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
  }, [props.goto]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!props.focus) return;
    view.current?.focus();
    props.onFocusDone();
  }, [props.focus]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      ref={host}
      className="documents__code"
      data-language={languageOf(props.name, props.text) ?? "plain"}
    />
  );
}
