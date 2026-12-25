// The rows of the tree as they are drawn; what a row does is the tree's.
import { memo, useEffect, useRef } from "react";
import type { DirEntry } from "../../ipc/types";
import { displayName, stemSelection, type Item, type Row } from "../../state/explorer";
import { badgeText, type FolderBadge } from "../../state/folderBadges";
import { Twisty } from "../common/Twisty";
import { Badges } from "./Badges";
import { iconFor, useIconTheme } from "./icons";

export interface Rename {
  path: string;
  error: string | null;
}

/** px; must match `.explorer__row` / `.explorer__message` in explorer.css. */
export const INDENT = 12;

/** Beyond its name: "link outside the project, cannot be opened", …. */
function describe(
  e: DirEntry,
  outsideOf: string,
  badges: readonly FolderBadge[] | null,
): string | undefined {
  const notes = [
    badges && badges.length > 0 && badgeText(badges),
    e.symlink &&
      (e.outsideRoot
        ? `link outside ${outsideOf}, cannot be opened`
        : e.broken
          ? "broken link"
          : "symbolic link"),
  ].filter(Boolean);
  return notes.length > 0 ? notes.join(", ") : undefined;
}

export interface ClickMods {
  ctrl: boolean;
  shift: boolean;
}

interface TreeRowProps {
  id: string;
  item: Extract<Item, { kind: "row" }>;
  selected: boolean;
  /** The row the keyboard is on. */
  focused: boolean;
  /** Waiting for Paste. */
  cut: boolean;
  dragged: boolean;
  /** Kodare's own folder; its badge says so in words. */
  dimmed: boolean;
  dropTarget: boolean;
  rename: Rename | null;
  onClick(row: Row, mods: ClickMods): void;
  onDoubleClick(row: Row): void;
  onRenameCommit(entry: DirEntry, name: string, byKey: boolean): void;
  onRenameCancel(byKey: boolean): void;
  /** What a link leads out of ("the project"). */
  outsideOf: string;
  badges: readonly FolderBadge[] | null;
}

export const TreeRow = memo(function TreeRow({
  id,
  item,
  selected,
  focused,
  cut,
  dragged,
  dimmed,
  dropTarget,
  rename,
  onClick,
  onDoubleClick,
  onRenameCommit,
  onRenameCancel,
  outsideOf,
  badges,
}: TreeRowProps) {
  useIconTheme();
  const { row, posinset, setsize } = item;
  const { entry, depth, expandable, expanded, usable } = row;
  const note = [describe(entry, outsideOf, badges), cut && "cut"].filter(Boolean).join(", ");
  const shown = displayName(entry.name);
  const classes = [
    "explorer__row",
    selected && "explorer__row--selected",
    focused && "explorer__row--focus",
    dropTarget && "explorer__row--drop-target",
    (cut || dragged) && "explorer__row--cut",
    dimmed && "explorer__row--dimmed",
    !usable && "explorer__row--unusable",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div
      id={id}
      role="treeitem"
      className={classes}
      data-path={entry.path}
      data-kind={entry.kind}
      aria-label={note ? `${shown}, ${note}` : shown}
      aria-level={depth + 1}
      aria-posinset={posinset}
      aria-setsize={setsize}
      aria-selected={selected}
      aria-expanded={expandable ? expanded : undefined}
      aria-disabled={usable ? undefined : true}
      title={note ? `${shown} (${note})` : undefined}
      style={{ paddingLeft: 6 + depth * INDENT }}
      onClick={
        rename
          ? undefined
          : (e) => onClick(row, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey })
      }
      onDoubleClick={rename ? undefined : () => onDoubleClick(row)}
    >
      <Twisty open={expandable ? expanded : null} />
      <img
        className="explorer__icon"
        src={iconFor(entry.name, entry.kind === "dir" && usable ? "dir" : "file", expanded)}
        alt=""
        width={16}
        height={16}
      />
      {rename ? (
        <RenameInput
          entry={entry}
          error={rename.error}
          onCommit={onRenameCommit}
          onCancel={onRenameCancel}
        />
      ) : (
        <span className="explorer__name">{shown}</span>
      )}
      {entry.symlink && (
        <span className="explorer__link" aria-hidden="true">
          ↪
        </span>
      )}
      {badges && <Badges badges={badges} />}
    </div>
  );
});

interface RenameInputProps {
  entry: DirEntry;
  error: string | null;
  onCommit(entry: DirEntry, name: string, byKey: boolean): void;
  onCancel(byKey: boolean): void;
}

function RenameInput({ entry, error, onCommit, onCancel }: RenameInputProps) {
  const ref = useRef<HTMLInputElement>(null);
  // Focus and select the stem once, when the field opens; a refresh meanwhile must not reselect.
  const initial = useRef(entry);
  useEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus();
    const [start, end] = stemSelection(initial.current.name, initial.current.kind === "dir");
    input.setSelectionRange(start, end);
  }, []);
  return (
    <span className="explorer__rename">
      <input
        ref={ref}
        className="explorer__rename-input"
        aria-label={`New name for ${displayName(entry.name)}`}
        aria-invalid={error !== null}
        defaultValue={entry.name}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") {
            e.preventDefault();
            if (!e.repeat) onCommit(entry, e.currentTarget.value, true);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onCancel(true);
          }
        }}
        // Leaving the field saves a changed name and cancels an unchanged one, as in VS Code; focus
        // is not pulled back.
        onBlur={(e) =>
          e.currentTarget.value === entry.name
            ? onCancel(false)
            : onCommit(entry, e.currentTarget.value, false)
        }
      />
      {error && (
        <span className="explorer__rename-error" role="alert">
          {error}
        </span>
      )}
    </span>
  );
}

interface CreateRowProps {
  depth: number;
  kind: "file" | "dir";
  error: string | null;
  onCommit(name: string): void;
  onCancel(byKey: boolean): void;
}

/** An error keeps it open. */
export function CreateRow({ depth, kind, error, onCommit, onCancel }: CreateRowProps) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <div
      className="explorer__row explorer__row--create"
      role="treeitem"
      aria-label={kind === "dir" ? "New folder" : "New file"}
      aria-level={depth + 1}
      style={{ paddingLeft: 6 + depth * INDENT }}
    >
      <Twisty open={null} />
      <img
        className="explorer__icon"
        src={iconFor("", kind === "dir" ? "dir" : "file")}
        alt=""
        width={16}
        height={16}
      />
      <span className="explorer__rename">
        <input
          ref={ref}
          className="explorer__rename-input"
          aria-label={kind === "dir" ? "Name of the new folder" : "Name of the new file"}
          aria-invalid={error !== null}
          onClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              if (!e.repeat) onCommit(e.currentTarget.value);
            } else if (e.key === "Escape") {
              e.preventDefault();
              onCancel(true);
            }
          }}
          onBlur={(e) =>
            e.currentTarget.value === "" ? onCancel(false) : onCommit(e.currentTarget.value)
          }
        />
        {error && (
          <span className="explorer__rename-error" role="alert">
            {error}
          </span>
        )}
      </span>
    </div>
  );
}
