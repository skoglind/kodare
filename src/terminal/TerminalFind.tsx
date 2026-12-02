// The terminal's find bar (T-INV-58, UX-09): searches the scrollback with xterm's search addon. Ctrl+Shift+F opens it
// (Ctrl+F stays the shell's). The newest output is at the bottom, so the search goes upwards: Enter / F3 find the
// match above, Shift+Enter / Shift+F3 the one below (as in VS Code's terminal); Escape closes it and gives the focus back to the terminal. Its field keeps
// the focus while it is open: its buttons do not take it (T-UX-01). All matches are highlighted and counted.
import { useEffect, useRef, useState } from "react";
import type { ISearchOptions, ISearchResultChangeEvent } from "@xterm/addon-search";
import type { Theme } from "../ipc/types";

/** What the bar needs of xterm's SearchAddon. */
export interface TerminalSearch {
  findNext(term: string, options?: ISearchOptions): boolean;
  findPrevious(term: string, options?: ISearchOptions): boolean;
  clearDecorations(): void;
  onDidChangeResults(cb: (e: ISearchResultChangeEvent) => void): { dispose(): void };
}

/** Matches highlighted and counted at most (the addon's limit); more show as "1000+ matches". */
export const HIGHLIGHT_LIMIT = 1000;

/** The computed value of `--name` (theme.css), or undefined (tests). */
function token(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || undefined;
}

/**
 * The match colours from the theme (`--terminal-match`, `--terminal-match-active`; xterm needs `#rrggbb`). Without
 * them (no stylesheet) the matches are only selected, not highlighted or counted.
 */
export function matchDecorations(): ISearchOptions["decorations"] {
  const match = token("--terminal-match");
  const active = token("--terminal-match-active");
  if (!match || !active) return undefined;
  return {
    matchBackground: match,
    matchOverviewRuler: match,
    activeMatchBackground: active,
    activeMatchColorOverviewRuler: active,
  };
}

/** The status text for a result event. */
export function resultStatus(e: ISearchResultChangeEvent, term: string): string {
  if (term === "") return "";
  if (e.resultCount === 0) return "No matches";
  if (e.resultCount >= HIGHLIGHT_LIMIT) return `${HIGHLIGHT_LIMIT}+ matches`;
  if (e.resultIndex < 0) return `${e.resultCount} ${e.resultCount === 1 ? "match" : "matches"}`;
  return `${e.resultIndex + 1} of ${e.resultCount}`;
}

export interface TerminalFindProps {
  search: TerminalSearch;
  /** The text the field starts with (the terminal's selection, when it is one short line). */
  initial: string;
  /** Changes each time Ctrl+Shift+F is pressed again: the field is focused and selected again. */
  request: number;
  /** The window theme: the highlights are drawn again in its colours. */
  theme: Theme;
  /** Closes the bar; the pane gives the focus back to the terminal. */
  onClose(): void;
}

export function TerminalFind(props: TerminalFindProps) {
  const field = useRef<HTMLInputElement>(null);
  const [term, setTerm] = useState(props.initial);
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [status, setStatus] = useState("");
  const latest = useRef({ term, caseSensitive, regex });
  latest.current = { term, caseSensitive, regex };
  const { search } = props;

  /** Finds the next (or previous) match; `incremental` keeps the current match while it still matches (typing). */
  const find = (direction: "next" | "previous", incremental = false) => {
    const { term: t, caseSensitive: cs, regex: re } = latest.current;
    if (t === "") {
      search.clearDecorations();
      setStatus("");
      return;
    }
    const options: ISearchOptions = {
      caseSensitive: cs,
      regex: re,
      incremental,
      decorations: matchDecorations(),
    };
    try {
      const found =
        direction === "next" ? search.findNext(t, options) : search.findPrevious(t, options);
      // Without decorations no result event comes: the status says only whether there is a match.
      if (!options.decorations) setStatus(found ? "" : "No matches");
    } catch {
      search.clearDecorations();
      setStatus("Invalid regular expression");
    }
  };

  useEffect(() => {
    const sub = search.onDidChangeResults((e) => setStatus(resultStatus(e, latest.current.term)));
    return () => {
      sub.dispose();
      try {
        search.clearDecorations();
      } catch {
        // The terminal (and its addon) went first: nothing left to clear.
      }
    };
  }, [search]);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, [props.request]);

  // Typing, and the options, search again from the current match; the newest output is at the bottom, so upwards.
  useEffect(() => {
    find("previous", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, caseSensitive, regex]);

  // A theme switch draws the highlights again in the new colours.
  const firstTheme = useRef(true);
  useEffect(() => {
    if (firstTheme.current) {
      firstTheme.current = false;
      return;
    }
    search.clearDecorations();
    find("previous", true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.theme]);

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
    } else if (e.key === "Enter" || e.key === "F3") {
      e.preventDefault();
      find(e.shiftKey ? "next" : "previous");
    }
  };

  /** Buttons act without taking the focus from the field (T-UX-01). */
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();
  const toggle = (label: string, title: string, on: boolean, set: (v: boolean) => void) => (
    <button
      type="button"
      className="terminal-find__toggle"
      aria-pressed={on}
      aria-label={title}
      title={title}
      onMouseDown={keepFocus}
      onClick={() => set(!on)}
    >
      {label}
    </button>
  );

  return (
    <div className="terminal-find" role="search" aria-label="Find in terminal" data-keeps-focus="">
      <input
        ref={field}
        className="terminal-find__field"
        type="text"
        aria-label="Find in terminal"
        placeholder="Find"
        autoComplete="off"
        spellCheck={false}
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {toggle("Aa", "Match case", caseSensitive, setCaseSensitive)}
      {toggle(".*", "Regular expression", regex, setRegex)}
      <span className="terminal-find__status" role="status">
        {status}
      </span>
      <button
        type="button"
        aria-label="Match above (Enter, F3)"
        title="Match above (Enter, F3)"
        onMouseDown={keepFocus}
        onClick={() => find("previous")}
      >
        ↑
      </button>
      <button
        type="button"
        aria-label="Match below (Shift+Enter, Shift+F3)"
        title="Match below (Shift+Enter, Shift+F3)"
        onMouseDown={keepFocus}
        onClick={() => find("next")}
      >
        ↓
      </button>
      <button
        type="button"
        aria-label="Close find (Escape)"
        title="Close find (Escape)"
        onMouseDown={keepFocus}
        onClick={props.onClose}
      >
        ×
      </button>
    </div>
  );
}
