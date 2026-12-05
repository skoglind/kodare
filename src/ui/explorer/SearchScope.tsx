// The search scope bar (TASK-000102): below the "Search in files" field, the folder searched as a chip (the whole
// project by default) that opens a picker of the project's folders, and ✕ to go back to the whole project. The picker
// is a filter field over a list (combobox pattern: the focus stays in the field, ↑/↓ move, Enter chooses, Esc
// closes); it lists the folders that hold files as the search walks them (searchScope.ts).
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import { toIpcError } from "../../ipc/errors";
import type { FileList } from "../../ipc/types";
import {
  filterFolders,
  foldersOf,
  MAX_LISTED,
  scopeLabel,
  type ScopeFolder,
} from "../../state/searchScope";
import { iconFor, useIconTheme } from "./icons";

export interface SearchScopeBarProps {
  projectId: string;
  /** The folder searched (wire path, "" = the whole project). */
  scope: string;
  onChange(scope: string): void;
  /** The project's files as the search walks them (fs_list_files). */
  listFiles(): Promise<FileList>;
}

export function SearchScopeBar({ projectId, scope, onChange, listFiles }: SearchScopeBarProps) {
  useIconTheme();
  const [open, setOpen] = useState(false);
  const chip = useRef<HTMLButtonElement>(null);
  const label = scopeLabel(scope);
  const choose = (next: string) => {
    setOpen(false);
    onChange(next);
    chip.current?.focus();
  };
  return (
    <div className="search-scope" data-search-scope={projectId}>
      <span className="search-scope__label" aria-hidden="true">
        In
      </span>
      <button
        ref={chip}
        type="button"
        className="search-scope__chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Folder searched: ${label}. Choose another folder`}
        title={`Search in ${scope === "" ? "the whole project" : label}: choose another folder`}
        data-scope={scope}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
      >
        <img className="explorer__icon" src={iconFor("", "dir")} alt="" width={16} height={16} />
        <span className="search-scope__path">{label}</span>
        <span className="search-scope__caret" aria-hidden="true">
          ▾
        </span>
      </button>
      {scope !== "" && (
        <button
          type="button"
          className="search-scope__reset"
          aria-label="Search the whole project"
          title="Search the whole project"
          onClick={() => choose("")}
        >
          ✕
        </button>
      )}
      {open && (
        <ScopePicker
          projectId={projectId}
          current={scope}
          listFiles={listFiles}
          chip={chip}
          onChoose={choose}
          onClose={(refocus) => {
            setOpen(false);
            if (refocus) chip.current?.focus();
          }}
        />
      )}
    </div>
  );
}

type Listing = { folders: ScopeFolder[]; limited: boolean } | { error: string } | null;

const ROOT: ScopeFolder = { path: "", name: scopeLabel(""), dir: "", key: "" };

/** A folder's shown path (the whole project for the root). */
const pathOf = (f: ScopeFolder) => (f.dir === "" ? f.name : `${f.dir}/${f.name}`);

function ScopePicker({
  projectId,
  current,
  listFiles,
  chip,
  onChoose,
  onClose,
}: {
  projectId: string;
  current: string;
  listFiles(): Promise<FileList>;
  chip: RefObject<HTMLButtonElement | null>;
  onChoose(scope: string): void;
  /** `refocus`: give the focus back to the chip (Esc), not when it went elsewhere. */
  onClose(refocus: boolean): void;
}) {
  const [filter, setFilter] = useState("");
  const [listing, setListing] = useState<Listing>(null);
  const [active, setActive] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const ids = useId();
  useEffect(() => field.current?.focus(), []);
  const listId = `${ids}-folders`;
  const optionId = (i: number) => `${ids}-folder-${i}`;

  useEffect(() => {
    let live = true;
    listFiles().then(
      (l) => live && setListing({ folders: foldersOf(l.files), limited: l.limited }),
      (e: unknown) => live && setListing({ error: toIpcError(e).message }),
    );
    return () => {
      live = false;
    };
  }, [listFiles]);

  // The whole project first while nothing is typed, then the folders that match.
  const { options, more } = useMemo(() => {
    const folders = listing && "folders" in listing ? listing.folders : [];
    const shown = filterFolders(folders, filter);
    return {
      options: filter.trim() === "" ? [ROOT, ...shown.folders] : shown.folders,
      more: shown.more,
    };
  }, [listing, filter]);
  // The current scope is where the keyboard starts; typing starts at the first match.
  const at =
    active ?? Math.max(0, filter.trim() === "" ? options.findIndex((o) => o.path === current) : 0);
  const index = Math.min(at, options.length - 1);

  useEffect(() => {
    if (index < 0) return;
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView?.({ block: "nearest" });
  }, [index]);

  const move = (to: number) => setActive(Math.max(0, Math.min(options.length - 1, to)));

  const note =
    listing === null
      ? "Listing folders…"
      : "error" in listing
        ? `Could not list the folders: ${listing.error}`
        : options.length === 0
          ? "No folder matches."
          : more
            ? `Only the first ${MAX_LISTED} folders are listed: type to narrow the list.`
            : listing.limited
              ? "The project has more files than are listed: some folders may be missing."
              : null;

  return (
    <div
      className="search-scope__picker"
      data-search-scope-picker={projectId}
      onBlur={(e) => {
        // Closed when the focus leaves it; a click on the chip closes it there (the chip toggles).
        const to = e.relatedTarget as Node | null;
        if (to && (e.currentTarget.contains(to) || chip.current === to)) return;
        onClose(false);
      }}
    >
      <input
        className="search-field__input"
        type="text"
        role="combobox"
        aria-label="Filter folders"
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={index >= 0 ? optionId(index) : undefined}
        placeholder="Filter folders"
        spellCheck={false}
        ref={field}
        value={filter}
        onChange={(e) => {
          setFilter(e.target.value);
          setActive(null);
        }}
        onKeyDown={(e) => {
          const handled = (() => {
            switch (e.key) {
              case "ArrowDown":
                move(index + 1);
                return true;
              case "ArrowUp":
                move(index - 1);
                return true;
              case "PageDown":
                move(index + 10);
                return true;
              case "PageUp":
                move(index - 10);
                return true;
              case "Enter":
                if (index >= 0) onChoose(options[index]!.path);
                return true;
              case "Escape":
                onClose(true);
                return true;
              default:
                return false;
            }
          })();
          if (handled) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      />
      <ul ref={list} id={listId} className="search-scope__list" role="listbox" aria-label="Folders">
        {options.map((o, i) => (
          <li
            key={o.path}
            id={optionId(i)}
            data-index={i}
            data-path={o.path}
            role="option"
            aria-selected={i === index}
            className={`search-scope__option${i === index ? " search-scope__option--active" : ""}`}
            aria-label={`${pathOf(o)}${o.path === current ? ", searched now" : ""}`}
            title={pathOf(o)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onChoose(o.path)}
          >
            <img
              className="explorer__icon"
              src={iconFor("", "dir")}
              alt=""
              width={16}
              height={16}
            />
            <span className="search-scope__name">{o.name}</span>
            {o.dir !== "" && <span className="search-scope__dir">{o.dir}</span>}
            {o.path === current && (
              <span className="search-scope__current" aria-hidden="true">
                ✓
              </span>
            )}
          </li>
        ))}
      </ul>
      {note && (
        <p className="search-scope__note" role="status">
          {note}
        </p>
      )}
    </div>
  );
}
