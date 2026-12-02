// The Git widget's uncommitted changes (T-INV-35; WA-09, WA-10, WA-11, WA-13; D-196):
// - grouped under "Conflicted", "Staged", "Changes", "Untracked", each heading with its count (a path staged and
//   changed again is in both); one letter per row, coloured, its meaning in the row's accessible name and tooltip;
// - the file name first, its folder after it dimmed and cut from its start, so a narrow panel keeps the name;
// - the first rows only (`LIMIT`) with "Show all N" / "Show fewer", so the list does not push the other widgets away;
// - one tab stop (arrows, Home, End move between the rows); a click shows the change in a preview tab, a double click
//   or Enter keeps the tab; a deleted file's change opens as a view of its own (T-INV-33);
// - a context menu (right click, the Menu key or Shift+F10): Show changes, Open file, Show history, Show in Explorer,
//   Copy path, Copy relative path — each only where it applies; the focus goes back to the row it was opened from
//   (T-UX-01).
import { useRef, useState, type KeyboardEvent } from "react";
import type { ChangedPath, RepoStatus } from "../../ipc/types";
import { gitDiffView, gitHistoryView, type ViewId } from "../../state/documents";
import { absolutePath } from "../../state/explorerActions";
import type { NoticeLevel } from "../../state/notices";
import { exactPath } from "../../state/wirePath";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { copyWithNotice } from "../../ui/git/CommitList";
import { selectableRow } from "../../ui/selection";
import { groupChanges, splitPath, type ChangeRow } from "./changes";
import { visible } from "./visible";

/** Rows shown before "Show all" (WA-11). */
export const LIMIT = 15;

/** What the list's rows do beside opening a change (the composition root's services; each entry needs its own). */
export interface ChangeActions {
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  /** Opens a project file to work on: a normal tab in its usual mode. */
  openFile?(projectId: string, path: string): void;
  /** Shows a project path in the Explorer (the Files tab). */
  reveal?(projectId: string, path: string): void;
  /** The project's folder, for "Copy path". */
  rootOf?(projectId: string): string | null;
}

export interface ChangeListProps {
  projectId: string;
  repo: RepoStatus;
  /** Shows a file's change: a preview tab, or a kept one (`keep`: a double click, Enter). */
  openDiff(path: string, keep: boolean): void;
  openView?(view: ViewId): void;
  actions?: ChangeActions;
}

/** A path inside the project. */
const inProject = (p: ChangedPath): p is ChangedPath & { path: string } => p.path !== null;
const isFolder = (p: ChangedPath): boolean => p.display.endsWith("/");
const isDeleted = (p: ChangedPath): boolean => p.code.includes("D");
/** A file of the project there is a file for: its change and the file itself can be opened. */
const openable = (p: ChangedPath): p is ChangedPath & { path: string } =>
  inProject(p) && !isFolder(p) && !isDeleted(p);

/** The row's shown path: a rename or copy as "old → new". */
const fullName = (p: ChangedPath): string =>
  p.from !== null ? `${visible(p.from)} → ${visible(p.display)}` : visible(p.display);

interface Menu {
  x: number;
  y: number;
  row: ChangeRow;
  back: HTMLElement | null;
}

export function ChangeList({ projectId, repo, openDiff, openView, actions = {} }: ChangeListProps) {
  const groups = groupChanges(repo);
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const [all, setAll] = useState(false);
  const [current, setCurrent] = useState(0);
  const [menu, setMenu] = useState<Menu | null>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const limit = all ? total : Math.min(total, LIMIT);
  const at = Math.min(current, Math.max(0, limit - 1));

  /** What the row's own activation does; null: nothing (outside the project). */
  const primary = (r: ChangeRow): ((keep: boolean) => void) | null => {
    const p = r.entry;
    if (openable(p)) return (keep) => openDiff(p.path, keep);
    if (inProject(p) && isDeleted(p) && !isFolder(p) && openView)
      // Deleted: there is no file to open; its change is a view of its own (T-INV-33, WA-04).
      return () => openView(gitDiffView(p.path));
    if (inProject(p) && isFolder(p) && actions.reveal)
      return () => actions.reveal!(projectId, p.path.replace(/\/$/, ""));
    return null;
  };

  const menuOf = (r: ChangeRow): MenuItem[] => {
    const p = r.entry;
    const items: MenuItem[] = [];
    const show = primary(r);
    if (show && !isFolder(p)) items.push({ label: "Show changes", onSelect: () => show(false) });
    if (openable(p) && actions.openFile)
      items.push({ label: "Open file", onSelect: () => actions.openFile!(projectId, p.path) });
    if (inProject(p) && !isFolder(p) && openView)
      items.push({ label: "Show history", onSelect: () => openView(gitHistoryView(p.path)) });
    if (inProject(p) && !isDeleted(p) && actions.reveal)
      items.push({
        label: "Show in Explorer",
        onSelect: () => actions.reveal!(projectId, p.path.replace(/\/$/, "")),
      });
    if (actions.copy) {
      if (inProject(p)) {
        const rel = exactPath(p.path);
        const root = actions.rootOf?.(projectId) ?? null;
        if (root !== null)
          items.push({
            label: "Copy path",
            onSelect: () => copyWithNotice(actions, absolutePath(root, rel), "the path"),
          });
        items.push({
          label: "Copy relative path",
          onSelect: () => copyWithNotice(actions, rel, "the relative path"),
        });
      } else
        items.push({
          // Outside the project: its path from the repository's top level, as Git shows it.
          label: "Copy path in the repository",
          onSelect: () => copyWithNotice(actions, p.display, "the path"),
        });
    }
    return items;
  };

  const showMenu = (r: ChangeRow, x: number, y: number, back: HTMLElement | null) => {
    if (menuOf(r).length > 0) setMenu({ x, y, row: r, back });
  };
  // The focus goes back to the row when the menu took it along (T-UX-01: a click elsewhere keeps its own focus).
  const closeMenu = () => {
    const back = menu?.back ?? null;
    setMenu(null);
    if (back)
      setTimeout(() => {
        const active = document.activeElement;
        if (back.isConnected && (active === null || active === document.body)) back.focus();
      }, 0);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number, r: ChangeRow) => {
    const row = rows.current[i];
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      if (!row) return;
      const box = row.getBoundingClientRect();
      showMenu(r, box.left, box.bottom, row);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const to: Record<string, number> = {
      ArrowDown: Math.min(limit - 1, i + 1),
      ArrowUp: Math.max(0, i - 1),
      Home: 0,
      End: limit - 1,
    };
    const next = to[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setCurrent(next);
    rows.current[next]?.focus();
  };

  let index = 0;
  return (
    <div className="git__changes">
      {groups.map((g) => {
        const shown = g.rows.slice(0, Math.max(0, limit - index));
        const titleId = `git-${projectId}-${g.id}`;
        const group = (
          <div key={g.id} className={`git__group git__group--${g.id}`}>
            <p className="git__group-title" id={titleId}>
              {g.title} <span className="git__group-count">{g.count}</span>
            </p>
            {shown.length > 0 && (
              <ul className="git__paths" aria-labelledby={titleId}>
                {shown.map((r) => {
                  const i = index++;
                  const p = r.entry;
                  const { name, dir } = splitPath(visible(p.display));
                  const run = primary(r);
                  const detail = [
                    ...(dir === "" ? [] : [dir]),
                    ...(p.from !== null ? [`from ${visible(p.from)}`] : []),
                  ].join(" · ");
                  const hint = !inProject(p)
                    ? "outside this project"
                    : openable(p)
                      ? "click: show the change; double click or Enter: keep the tab"
                      : isFolder(p)
                        ? "a folder: show it in the Explorer"
                        : run
                          ? "deleted: show what it had"
                          : "deleted";
                  return (
                    <li
                      key={r.key}
                      className={`git__path git__path--${r.group}`}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        const keyboard = e.clientX === 0 && e.clientY === 0;
                        const box = e.currentTarget.getBoundingClientRect();
                        showMenu(
                          r,
                          keyboard ? box.left : e.clientX,
                          keyboard ? box.bottom : e.clientY,
                          rows.current[i] ?? null,
                        );
                      }}
                    >
                      <span
                        className={`git__letter git__letter--${letterClass(r.letter)}`}
                        aria-hidden="true"
                        title={r.meaning}
                      >
                        {r.letter}
                      </span>
                      <button
                        type="button"
                        ref={(b) => {
                          rows.current[i] = b;
                        }}
                        className={`git__open${run ? "" : " git__open--inert"}`}
                        tabIndex={i === at ? 0 : -1}
                        aria-label={`${visible(p.display)}, ${r.meaning}`}
                        aria-disabled={run ? undefined : true}
                        title={`${fullName(p)} (${r.meaning})\n${hint}`}
                        onFocus={() => setCurrent(i)}
                        onKeyDown={(e) => onKeyDown(e, i, r)}
                        onDoubleClick={() => run?.(true)}
                        // A click shows a preview; Enter (detail 0) keeps the tab, as in the Explorer.
                        {...selectableRow((e) => run?.(e.detail === 0))}
                      >
                        <span className="git__file">{name}</span>
                        {detail !== "" && (
                          <span className="git__dir">
                            <bdi>{detail}</bdi>
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        );
        return group;
      })}
      {(total > LIMIT || repo.more > 0) && (
        <p className="git__more">
          {total > LIMIT && (
            <button
              type="button"
              className="git__show-all"
              aria-expanded={all}
              onClick={() => setAll((a) => !a)}
            >
              {all ? "Show fewer" : `Show all ${total}`}
            </button>
          )}
          {repo.more > 0 && (
            <span>
              {total > LIMIT ? " · " : ""}
              {repo.more} more not listed
            </span>
          )}
        </p>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          heading={fullName(menu.row.entry)}
          label={`Actions for ${visible(menu.row.entry.display)}`}
          items={menuOf(menu.row)}
          onClose={closeMenu}
        />
      )}
    </div>
  );
}

/** The letter's colour class (a theme token each, `shell.css`). */
function letterClass(letter: string): string {
  switch (letter) {
    case "A":
    case "?":
      return "added";
    case "D":
    case "U":
      return "removed";
    case "R":
    case "C":
      return "moved";
    default:
      return "modified";
  }
}
