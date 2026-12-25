// The terminal's find bar. The newest output is at the bottom, so Enter and F3 search upwards, Shift+Enter and
// Shift+F3 downwards (as in VS Code's terminal).
import { useEffect, useRef, useState } from "react";
import type { ISearchOptions, ISearchResultChangeEvent } from "@xterm/addon-search";
import { Button } from "../ui/common/Button";
import { FindToggle } from "../ui/common/FindToggle";
import type { Theme } from "../ipc/types";
import { themeToken } from "./themeToken";

interface TerminalSearch {
  findNext(term: string, options?: ISearchOptions): boolean;
  findPrevious(term: string, options?: ISearchOptions): boolean;
  clearDecorations(): void;
  onDidChangeResults(cb: (e: ISearchResultChangeEvent) => void): { dispose(): void };
}

/** The addon's limit; more show as "1000+ matches". */
export const HIGHLIGHT_LIMIT = 1000;

/** From the theme; xterm needs `#rrggbb`. Without them matches are selected, but not highlighted or counted. */
function matchDecorations(): ISearchOptions["decorations"] {
  const match = themeToken("--terminal-match");
  const active = themeToken("--terminal-match-active");
  if (!match || !active) return undefined;
  return {
    matchBackground: match,
    matchOverviewRuler: match,
    activeMatchBackground: active,
    activeMatchColorOverviewRuler: active,
  };
}

function resultStatus(e: ISearchResultChangeEvent, term: string): string {
  if (term === "") return "";
  if (e.resultCount === 0) return "No matches";
  if (e.resultCount >= HIGHLIGHT_LIMIT) return `${HIGHLIGHT_LIMIT}+ matches`;
  if (e.resultIndex < 0) return `${e.resultCount} ${e.resultCount === 1 ? "match" : "matches"}`;
  return `${e.resultIndex + 1} of ${e.resultCount}`;
}

interface TerminalFindProps {
  search: TerminalSearch;
  initial: string;
  /** Changes when Ctrl+Shift+F is pressed again: the field is focused and selected again. */
  request: number;
  theme: Theme;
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

  /** `incremental` keeps the current match while it still matches (typing). */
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

  useEffect(() => {
    find("previous", true);
    // `find` is a new closure each render and reads the latest state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, caseSensitive, regex]);

  const firstTheme = useRef(true);
  useEffect(() => {
    if (firstTheme.current) {
      firstTheme.current = false;
      return;
    }
    search.clearDecorations();
    find("previous", true);
    // `find` is a new closure each render and reads the latest state.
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

  /** Buttons act without taking the focus from the field. */
  const keepFocus = (e: React.MouseEvent) => e.preventDefault();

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
      <FindToggle title="Match case" on={caseSensitive} onChange={setCaseSensitive}>
        Aa
      </FindToggle>
      <FindToggle title="Regular expression" on={regex} onChange={setRegex}>
        .*
      </FindToggle>
      <span className="terminal-find__status" role="status">
        {status}
      </span>
      <Button
        kind="icon"
        aria-label="Match above (Enter, F3)"
        title="Match above (Enter, F3)"
        onMouseDown={keepFocus}
        onClick={() => find("previous")}
      >
        ↑
      </Button>
      <Button
        kind="icon"
        aria-label="Match below (Shift+Enter, Shift+F3)"
        title="Match below (Shift+Enter, Shift+F3)"
        onMouseDown={keepFocus}
        onClick={() => find("next")}
      >
        ↓
      </Button>
      <Button
        kind="icon"
        aria-label="Close find (Escape)"
        title="Close find (Escape)"
        onMouseDown={keepFocus}
        onClick={props.onClose}
      >
        ×
      </Button>
    </div>
  );
}
