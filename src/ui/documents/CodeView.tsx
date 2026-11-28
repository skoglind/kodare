// Text documents in CodeMirror 6 (ADR-0001; REQ-DOC-08, -12, -16, -17; AC-M3-18, -19 edit/raw, -23, -44): syntax
// highlighting by file type, line numbers, read-only View / Raw and editable Edit, the file's own line separator,
// the scroll position and undo history per tab, "go to line" with a selected range.
//
// Line breaks (F-T-M3-08-01): CodeMirror splits on \r\n, \r and \n as usual, so pasted text of any style becomes
// proper lines; the text handed to the store is joined with the file's separator (CRLF files stay CRLF).
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { shell } from "@codemirror/legacy-modes/mode/shell";
import { toml } from "@codemirror/legacy-modes/mode/toml";
import {
  Annotation,
  Compartment,
  EditorState,
  Text,
  Transaction,
  type Extension,
} from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { GoTo } from "../../state/documents";
import { languageOf, lineSeparatorOf, positionOf, type LanguageKey } from "./languages";
import { inlineBlame, setBlame, type BlameData } from "./blame";
import { scrollReporter } from "./scrollReporter";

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
}

/** What an editor's listeners share across mounts: the latest props, the text last handed to the store, a pending
 * delayed change, the file's line separator and the compartments for mode switches. */
interface Holder {
  props: CodeViewProps;
  synced: string;
  timer: ReturnType<typeof setTimeout> | undefined;
  sep: "\r\n" | "\n";
  readOnly: Compartment;
  gutter: Compartment;
  /** Language and accessible name follow the file name (a rename keeps the editor state, F-M3-A-04). */
  name: Compartment;
  /** The name the state's language and label were made for. */
  madeFor: string;
}

/** One kept editor per document: its state and its holder. */
export type EditorCache = Map<string, { state: EditorState; holder: Holder }>;

const TOML = StreamLanguage.define(toml);
const SHELL = StreamLanguage.define(shell);

/** One language extension per key, built once: a new instance would reset the parse tree on every reconfigure
 * (F-T-M4-01-03). */
const languages = new Map<LanguageKey | null, Extension>();
function language(key: LanguageKey | null): Extension {
  let ext = languages.get(key);
  if (!ext) languages.set(key, (ext = buildLanguage(key)));
  return ext;
}

function buildLanguage(key: LanguageKey | null): Extension {
  switch (key) {
    case "json":
      return json();
    case "jsonc":
      // JSON with comments: the JavaScript grammar reads comments; the strict JSON one marks them as errors.
      return javascript();
    case "yaml":
      return yaml();
    case "toml":
      return TOML;
    case "sql":
      return sql();
    case "javascript":
      return javascript();
    case "jsx":
      return javascript({ jsx: true });
    case "typescript":
      return javascript({ typescript: true });
    case "tsx":
      return javascript({ typescript: true, jsx: true });
    case "rust":
      return rust();
    case "python":
      return python();
    case "markdown":
      return markdown();
    case "shell":
      return SHELL;
    case null:
      return [];
  }
}

const highlight = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.modifier, tags.controlKeyword, tags.operatorKeyword],
    color: "#c792ea",
  },
  { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "#c3e88d" },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: "#f78c6c" },
  // ≥ 4.5:1 on the panel background (F-T-M3-08-08).
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: "#8b98ad",
    fontStyle: "italic",
  },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#82aaff" },
  { tag: [tags.typeName, tags.className, tags.namespace], color: "#ffcb6b" },
  { tag: [tags.propertyName, tags.attributeName], color: "#89ddff" },
  { tag: [tags.heading], color: "#82aaff", fontWeight: "bold" },
  { tag: [tags.link, tags.url], color: "#89ddff", textDecoration: "underline" },
  { tag: [tags.emphasis], fontStyle: "italic" },
  { tag: [tags.strong], fontWeight: "bold" },
  { tag: [tags.meta, tags.processingInstruction], color: "#9aa5b4" },
]);

const theme = EditorView.theme(
  {
    "&": { height: "100%", color: "var(--text)", backgroundColor: "var(--panel)" },
    ".cm-scroller": { fontFamily: "var(--font-mono)", fontSize: "13px", lineHeight: "18px" },
    ".cm-content": { caretColor: "var(--text)" },
    ".cm-gutters": {
      backgroundColor: "var(--panel)",
      color: "var(--muted)",
      borderRight: "1px solid var(--border)",
    },
    ".cm-activeLine": { backgroundColor: "rgb(255 255 255 / 0.03)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--text)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": {
      backgroundColor: "color-mix(in srgb, var(--accent) 35%, transparent)",
    },
    "&.cm-focused": { outline: "1px solid var(--accent)", outlineOffset: "-1px" },
  },
  { dark: true },
);

/** Texts above this size reach the store with a short delay instead of on every keystroke (F-T-M3-08-06). */
const LARGE = 256 * 1024;
const CHANGE_DELAY_MS = 150;

/** Marks a change that came from the store (text replaced from outside): it is not handed back (F-T-M3-10-02). */
const fromStore = Annotation.define<boolean>();

const readOnlyOf = (editable: boolean) => EditorState.readOnly.of(!editable);
const nameExtensions = (name: string, text: string): Extension => [
  language(languageOf(name, text)),
  EditorView.contentAttributes.of({ "aria-label": `Contents of ${name}` }),
];
const gutterOf = (shown: boolean) => (shown ? lineNumbers() : []);

/** The text as the file writes it. */
const written = (state: EditorState, sep: string) => state.doc.sliceString(0, undefined, sep);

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
  holder.synced = written(state, holder.sep);
  holder.props.onChange(holder.synced);
}

function createState(holder: Holder): EditorState {
  const p = holder.props;
  // A restored scroll position also places the caret there: focusing the editor scrolls to the caret, which would
  // otherwise jump back to the top (AC-M3-27).
  const doc = Text.of(p.text.split(/\r\n|\r|\n/));
  const caret = doc.line(Math.min(Math.max(0, p.scrollTop), doc.lines - 1) + 1).from;
  return EditorState.create({
    doc,
    selection: { anchor: caret },
    extensions: [
      holder.gutter.of(gutterOf(p.lineNumbers)),
      history(),
      drawSelection(),
      highlightActiveLine(),
      inlineBlame(),
      // Ctrl+S: hand over pending text first, then let the panel save (`false` passes the key on). Nothing is
      // pending in a read-only view, so nothing is handed over (F-T-M3-10-01).
      keymap.of([
        { key: "Mod-s", run: (v) => (holder.timer && flush(holder, v.state), false) },
        ...defaultKeymap,
        ...historyKeymap,
      ]),
      holder.name.of(nameExtensions(p.name, p.text)),
      syntaxHighlighting(highlight),
      theme,
      // Read-only stays focusable and selectable (F-T-M3-08-03): only the readOnly facet, never editable=false.
      holder.readOnly.of(readOnlyOf(p.editable)),
      EditorView.updateListener.of((u) => {
        if (!u.docChanged) return;
        if (u.transactions.every((t) => t.annotation(fromStore))) {
          holder.synced = written(u.state, holder.sep);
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
    // A kept state is reused only while it still shows what the store has.
    if (!holder || !state || written(state, holder.sep) !== props.text) {
      holder = {
        props,
        synced: props.text,
        timer: undefined,
        sep: lineSeparatorOf(props.text),
        readOnly: new Compartment(),
        gutter: new Compartment(),
        name: new Compartment(),
        madeFor: props.name,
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
    // The current mode on a kept state; language and label only after a rename (a reconfigure re-parses).
    const renamed = h.madeFor !== props.name;
    h.madeFor = props.name;
    v.dispatch({
      effects: [
        h.readOnly.reconfigure(readOnlyOf(props.editable)),
        h.gutter.reconfigure(gutterOf(props.lineNumbers)),
        ...(renamed ? [h.name.reconfigure(nameExtensions(props.name, props.text))] : []),
        setBlame.of(props.blame ?? null),
      ],
    });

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
    return () => {
      registered?.(null);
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
    // The file may have changed its line separator too (F-T-M4-04-10).
    h.sep = lineSeparatorOf(props.text);
    const change = changeBetween(v.state.doc.toString(), props.text.replace(/\r\n?/g, "\n"));
    if (change) {
      // Reloaded from disk (AC-M4-03): only the part that differs is replaced, so the caret, the scroll position and
      // the undo history elsewhere stay where they belong (F-T-M4-04-02); the reload itself is not an undo step.
      const top = v.scrollDOM.scrollTop;
      v.dispatch({
        changes: change,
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
