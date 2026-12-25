// A combobox: the focus stays in the filter field.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Button } from "../common/Button";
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
import { listFieldKeys } from "../listFieldKeys";
import { useRead } from "../useRead";
import { foundText, optionIdOf, useFoundTold } from "../announce";
import { LOADING_TEXT } from "../../text/loading";

interface SearchScopeBarProps {
  projectId: string;
  /** A wire path; "" = the whole project. */
  scope: string;
  onChange(scope: string): void;
  listFiles(): Promise<FileList>;
  /** At the end of the row. */
  children?: ReactNode;
}

export function SearchScopeBar({
  projectId,
  scope,
  onChange,
  listFiles,
  children,
}: SearchScopeBarProps) {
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
      <Button
        ref={chip}
        className="search-scope__chip"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`Folder searched: ${label}. Choose another folder`}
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
      </Button>
      {scope !== "" && (
        <Button
          kind="icon"
          className="search-scope__reset"
          aria-label="Search the whole project"
          title="Search the whole project"
          onClick={() => choose("")}
        >
          ×
        </Button>
      )}
      {children && <span className="search-scope__options">{children}</span>}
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
  const [active, setActive] = useState<number | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const ids = useId();
  useEffect(() => field.current?.focus(), []);
  const listId = `${ids}-folders`;

  const read = useRead(async () => {
    const l = await listFiles();
    return { folders: foldersOf(l.files), limited: l.limited };
  }, [listFiles]);
  const listing = useMemo<Listing>(
    () => (read.failed ? { error: toIpcError(read.error).message } : (read.data ?? null)),
    [read.failed, read.error, read.data],
  );

  // The whole project first while nothing is typed.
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
    list.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: "nearest" });
  }, [index]);

  const optionId = (i: number) => optionIdOf(listId, options[i]!.path);
  useFoundTold(
    filter.trim() !== "" && options[0] ? foundText(options.length, pathOf(options[0])) : null,
  );

  const move = (to: number) => setActive(Math.max(0, Math.min(options.length - 1, to)));

  const note =
    listing === null
      ? LOADING_TEXT
      : "error" in listing
        ? `Could not list the folders: ${listing.error}`
        : options.length === 0
          ? "No matches"
          : more
            ? `First ${MAX_LISTED} folders`
            : listing.limited
              ? "Some folders may be missing"
              : null;

  return (
    <div
      className="search-scope__picker popup"
      data-search-scope-picker={projectId}
      onBlur={(e) => {
        // A click on the chip closes it there (the chip toggles).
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
        aria-expanded={options.length > 0}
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
        onKeyDown={(e) =>
          listFieldKeys(e, {
            index,
            move,
            onChoose: () => onChoose(options[index]!.path),
            onClose: () => onClose(true),
          })
        }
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
