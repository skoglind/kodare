// The quick-open palette (Ctrl+P; REQ-NAV-01..04; AC-M3-40..42): at the top of the window, the project's files
// filtered by fuzzy match as you type (quickOpen.ts), matched characters highlighted; ↑/↓/Enter choose, Esc or a
// click outside closes. The last file list is shown at once and refreshed in the background; `name:42` opens at a
// line. The caller restores the focus on close.
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { toIpcError } from "../ipc/errors";
import type { FileList } from "../ipc/types";
import { filterFiles, parseQuery, prepare } from "../state/quickOpen";
import { shownPath } from "../state/wirePath";

export interface QuickOpenSource {
  /** The list shown last time for this project (null before the first). */
  last(projectId: string): FileList | null;
  /** Lists the project's files again (following the Explorer filter). */
  refresh(projectId: string): Promise<FileList>;
  /** Recently opened files, most recent first (wire paths). */
  recents(projectId: string): readonly string[];
}

export interface QuickOpenProps {
  projectId: string;
  source: QuickOpenSource;
  onChoose(path: string, line: number | null): void;
  onClose(): void;
  /** The field, so Ctrl+P while open can return to it. */
  inputRef?: RefObject<HTMLInputElement | null>;
}

/** A wire path as text (non-UTF-8 components decoded like the tree). */
const shown = shownPath;

function Highlighted({
  text,
  from,
  positions,
}: {
  text: string;
  from: number;
  positions: Set<number>;
}) {
  const parts: { text: string; match: boolean }[] = [];
  for (let i = 0; i < text.length; i++) {
    const match = positions.has(from + i);
    const last = parts[parts.length - 1];
    if (last && last.match === match) last.text += text[i];
    else parts.push({ text: text[i]!, match });
  }
  return (
    <>
      {parts.map((p, i) =>
        p.match ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
      )}
    </>
  );
}

export function QuickOpen({ projectId, source, onChoose, onClose, inputRef }: QuickOpenProps) {
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<FileList | null>(() => source.last(projectId));
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);

  // The last list at once; a fresh one in the background (AC-M3-42).
  useEffect(() => {
    let live = true;
    source.refresh(projectId).then(
      (f) => live && setFiles(f),
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
    };
  }, [projectId, source]);

  const prepared = useMemo(() => {
    const wire = files?.files ?? [];
    return { wire, list: prepare(wire.map(shown)) };
  }, [files]);
  const recents = useMemo(() => source.recents(projectId).map(shown), [source, projectId]);
  const { query, line } = parseQuery(input);
  // Mapped back by list index: two files may show the same text (F-T-M3-12-10).
  const items = useMemo(
    () =>
      filterFiles(prepared.list, query, recents).map((item) => ({
        ...item,
        wire: prepared.wire[item.index]!,
      })),
    [prepared, query, recents],
  );
  // Kept within the list when it changes under the selection (F-T-M3-12-08).
  const current = items.length === 0 ? -1 : Math.min(Math.max(0, selected), items.length - 1);

  useEffect(() => setSelected(0), [input]);
  useEffect(() => {
    if (current >= 0) list.current?.children[current]?.scrollIntoView?.({ block: "nearest" });
  }, [current]);

  const choose = (i: number) => {
    const item = items[i];
    if (item) onChoose(item.wire, line);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // An input method composing text owns Enter and Esc (F-T-M3-12-09).
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    const step = (by: number) => setSelected(Math.min(items.length - 1, Math.max(0, current + by)));
    const handled = (() => {
      switch (e.key) {
        case "ArrowDown":
          step(1);
          return true;
        case "ArrowUp":
          step(-1);
          return true;
        case "PageDown":
          step(10);
          return true;
        case "PageUp":
          step(-10);
          return true;
        case "Enter":
          if (current >= 0) choose(current);
          return true;
        case "Escape":
          onClose();
          return true;
        case "Tab":
          // The palette is modal with one field: the focus stays in it (F-T-M3-12-06).
          return true;
        default:
          return false;
      }
    })();
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  // The cap notice stays with "No matching files": the file may be beyond it (F-T-M3-12-13).
  const notes = [
    error && `Could not list the files: ${error}`,
    files === null && !error && "Listing files…",
    files !== null && items.length === 0 && "No matching files",
    files?.limited && "Not every file is listed (more than 50,000).",
  ].filter((n): n is string => typeof n === "string");

  return (
    <div
      className="quick-open__backdrop"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // No blur to <body> after the focus went back where it was (F-T-M3-12-05).
        e.preventDefault();
        onClose();
      }}
    >
      <div
        className="quick-open"
        role="dialog"
        aria-label="Quick open"
        aria-modal="true"
        onKeyDown={onKeyDown}
        onMouseDown={(e) => {
          // Clicks on the dialog's own surface keep the keyboard in the field (F-T-M3-12-06).
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        <input
          ref={inputRef}
          className="quick-open__input"
          aria-label="Go to file"
          placeholder="Go to file (name:line opens at a line)"
          autoFocus
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current >= 0 ? `${listId}-${current}` : undefined}
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        {notes.map((n) => (
          <p key={n} className="quick-open__note" role="status">
            {n}
          </p>
        ))}
        <ul ref={list} id={listId} className="quick-open__list" role="listbox" aria-label="Files">
          {items.map((item, i) => {
            const slash = item.path.lastIndexOf("/");
            const positions = new Set(item.positions);
            return (
              <li
                key={item.index}
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                className={`quick-open__item${i === current ? " quick-open__item--selected" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => i !== current && setSelected(i)}
                onClick={() => choose(i)}
              >
                <span className="quick-open__name">
                  <Highlighted
                    text={item.path.slice(slash + 1)}
                    from={slash + 1}
                    positions={positions}
                  />
                </span>
                {slash > 0 && (
                  <span className="quick-open__dir">
                    <Highlighted text={item.path.slice(0, slash)} from={0} positions={positions} />
                  </span>
                )}
                {item.recent && <span className="quick-open__recent">recent</span>}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
