// The caller restores the focus on close.
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";
import { toIpcError } from "../ipc/errors";
import type { FileList } from "../ipc/types";
import { findItems, markedIn, withItems, type FoundItem } from "../state/findItems";
import { filterFiles, parseQuery, prepare } from "../state/quickOpen";
import { shownPath } from "../state/wirePath";
import { filterCommands, type PaletteCommand } from "./commands";
import { listFieldKeys } from "./listFieldKeys";
import type { ShortcutAction } from "../state/shortcuts";
import { useRead } from "./useRead";
import { foundText, optionIdOf, useFoundTold } from "./announce";
import { LOADING_TEXT } from "../text/loading";
import { useCountsAsModal } from "./Dialog";

export interface QuickOpenSource {
  last(projectId: string): FileList | null;
  refresh(projectId: string): Promise<FileList>;
  recents(projectId: string): readonly string[];
  /** Without it only files are found. */
  items?: ItemSource;
}

/** The project's tasks and decisions. */
export interface ItemSource {
  now(projectId: string): readonly FoundItem[];
  archived(projectId: string): Promise<readonly FoundItem[]>;
}

interface QuickOpenProps {
  projectId: string;
  source: QuickOpenSource;
  /** What the field holds at first: `>` is the list of commands. */
  start?: string;
  onChoose(path: string, line: number | null): void;
  onChooseItem?(id: string): void;
  onClose(): void;
  inputRef?: RefObject<HTMLInputElement | null>;
  commands: {
    list(): readonly PaletteCommand[];
    run(action: ShortcutAction): void;
  };
}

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

export function QuickOpen({
  projectId,
  source,
  start = "",
  onChoose,
  onChooseItem,
  onClose,
  inputRef,
  commands,
}: QuickOpenProps) {
  useCountsAsModal();
  const [input, setInput] = useState(start);
  const initial = useMemo(() => source.last(projectId), [source, projectId]);
  const [selected, setSelected] = useState(0);
  /**
   * With an active option from the start, Orca hears of the option alone: it does not say that the
   * field has the focus, and takes the letters typed as its own commands.
   */
  const [used, setUsed] = useState(false);
  const listId = useId();
  const list = useRef<HTMLUListElement>(null);

  const read = useRead(() => source.refresh(projectId), [projectId, source]);
  const files: FileList | null = read.data ?? initial;
  const error = read.failed ? toIpcError(read.error).message : null;

  const prepared = useMemo(() => {
    const wire = files?.files ?? [];
    return { wire, list: prepare(wire.map(shown)) };
  }, [files]);
  const recents = useMemo(() => source.recents(projectId).map(shown), [source, projectId]);
  const commandMode = input.startsWith(">");
  const { query, line } = parseQuery(commandMode ? "" : input);
  // By list index: two files may show the same text.
  const fileRows = useMemo(
    () =>
      commandMode
        ? []
        : filterFiles(prepared.list, query, recents).map((item) => ({
            ...item,
            wire: prepared.wire[item.index]!,
          })),
    [commandMode, prepared, query, recents],
  );
  const listed = useMemo(() => source.items?.now(projectId) ?? [], [source, projectId]);
  const archive = useRead(
    () => source.items?.archived(projectId) ?? Promise.resolve([]),
    [projectId, source],
  );
  const known = useMemo(() => [...listed, ...(archive.data ?? [])], [listed, archive.data]);
  const items = useMemo(
    () => (commandMode ? [] : withItems(fileRows, findItems(known, query), query, line)),
    [commandMode, fileRows, known, query, line],
  );
  const commandItems = useMemo(
    () => (commandMode ? filterCommands(commands.list(), input.slice(1)) : []),
    [commandMode, commands, input],
  );
  const count = commandMode ? commandItems.length : items.length;
  const current = count === 0 ? -1 : Math.min(Math.max(0, selected), count - 1);

  useEffect(() => setSelected(0), [input]);
  useEffect(() => {
    if (current >= 0) list.current?.children[current]?.scrollIntoView({ block: "nearest" });
  }, [current]);

  const choose = (i: number) => {
    if (commandMode) {
      const action = commandItems[i]?.action;
      if (action) commands.run(action);
      return;
    }
    const item = items[i];
    if (!item) return;
    if (!("id" in item)) return onChoose(item.wire, line);
    onChooseItem?.(item.id);
  };
  const onKeyDown = (e: KeyboardEvent) =>
    listFieldKeys(e, {
      index: current,
      move: (to) => {
        setUsed(true);
        setSelected(Math.min(count - 1, Math.max(0, to)));
      },
      onChoose: () => choose(current),
      onClose,
      holdTab: true,
    });

  // The cap notice stays with "No matches": the file may be beyond it.
  const notes = (
    commandMode
      ? [commandItems.length === 0 && "No matches"]
      : [
          error && `Could not list the files: ${error}`,
          archive.failed && `Could not read the archive: ${toIpcError(archive.error).message}`,
          files === null && !error && LOADING_TEXT,
          files !== null && items.length === 0 && "No matches",
          files?.limited && "Only the first 50,000 files are listed",
        ]
  ).filter((n): n is string => typeof n === "string");

  // By what it is: a new first match under an old id would not be told.
  const keyOf = (i: number): string => {
    const c = commandItems[i];
    if (c) return `${c.area ?? ""}:${c.name}`;
    const item = items[i]!;
    return "id" in item ? item.id : item.path;
  };
  const nameOf = (i: number): string => {
    const c = commandItems[i];
    if (c) return c.name;
    const item = items[i]!;
    return "id" in item ? item.text : item.path.slice(item.path.lastIndexOf("/") + 1);
  };
  const typed = commandMode ? input.length > 1 : query !== "";
  useFoundTold(typed && count > 0 ? foundText(count, nameOf(0)) : null);

  const option = (i: number, look = "") => ({
    id: optionIdOf(listId, keyOf(i)),
    role: "option",
    "aria-selected": i === current,
    className: `quick-open__item${i === current ? " quick-open__item--selected" : ""}${look}`,
    onMouseDown: (e: MouseEvent) => e.preventDefault(),
    onMouseMove: () => i !== current && setSelected(i),
    onClick: () => choose(i),
  });

  return (
    <div
      className="quick-open__backdrop"
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        // No blur to <body> after the focus went back where it was.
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
          // Clicks on the dialog's own surface keep the keyboard in the field.
          if (!(e.target instanceof HTMLInputElement)) e.preventDefault();
        }}
      >
        <input
          ref={inputRef}
          className="quick-open__input"
          aria-label={commandMode ? "Run a command" : "Go to file"}
          placeholder={`${source.items ? "File, name:line, task or decision" : "File or name:line"} (> for commands and shortcuts)`}
          autoFocus
          spellCheck={false}
          role="combobox"
          aria-expanded={count > 0}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={
            used && current >= 0 ? optionIdOf(listId, keyOf(current)) : undefined
          }
          value={input}
          onChange={(e) => {
            setUsed(true);
            setInput(e.target.value);
          }}
        />
        {notes.map((n) => (
          <p key={n} className="quick-open__note" role="status">
            {n}
          </p>
        ))}
        <ul
          ref={list}
          id={listId}
          className="quick-open__list"
          role="listbox"
          aria-label={commandMode ? "Commands" : source.items ? "Files, tasks, decisions" : "Files"}
        >
          {commandItems.map((c, i) => (
            <li
              key={`${c.area ?? ""}:${c.name}`}
              {...option(i, c.action === null ? " quick-open__item--listed" : "")}
              aria-disabled={c.action === null || undefined}
            >
              <span className="quick-open__name">{c.name}</span>
              {c.area && <span className="quick-open__dir">{c.area}</span>}
              {c.keys !== "" && <kbd className="quick-open__keys">{c.keys}</kbd>}
            </li>
          ))}
          {items.map((item, i) => {
            if ("id" in item)
              return (
                <li key={item.id} {...option(i)}>
                  <span className="quick-open__title">
                    <Highlighted
                      text={item.text}
                      from={0}
                      positions={new Set(markedIn(item.text, query))}
                    />
                  </span>
                  <span className="quick-open__recent">{item.state}</span>
                </li>
              );
            const slash = item.path.lastIndexOf("/");
            const positions = new Set(item.positions);
            return (
              <li key={item.index} {...option(i)}>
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
