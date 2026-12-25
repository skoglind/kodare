import { useState } from "react";
import { Button } from "../../ui/common/Button";
import type { ChangedPath, RepoStatus } from "../../ipc/types";
import { gitDiffView, gitHistoryView, type ViewId } from "../../state/documents";
import { absolutePath } from "../../state/explorerActions";
import type { NoticeLevel } from "../../state/notices";
import { exactPath } from "../../state/wirePath";
import { ContextMenu, rowMenuEvents, useRowMenu, type MenuItem } from "../../ui/ContextMenu";
import { copyWithNotice } from "../../ui/notify";
import { previewRow } from "../../ui/selection";
import { groupChanges, splitPath, type ChangeRow } from "./changes";
import { visible } from "../../text/visible";
import { useRovingRows } from "../../ui/common/useRovingRows";

const LIMIT = 15;

/** An entry whose service is missing is left out. */
export interface ChangeActions {
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  /** A normal tab in its usual mode. */
  openFile?(projectId: string, path: string): void;
  reveal?(projectId: string, path: string): void;
  /** For "Copy path". */
  rootOf?(projectId: string): string | null;
}

interface ChangeListProps {
  projectId: string;
  repo: RepoStatus;
  /** `keep`: a double click or Enter; else a preview tab. */
  openDiff(path: string, keep: boolean): void;
  openView?(view: ViewId): void;
  actions?: ChangeActions;
}

const inProject = (p: ChangedPath): p is ChangedPath & { path: string } => p.path !== null;
const isFolder = (p: ChangedPath): boolean => p.display.endsWith("/");
const isDeleted = (p: ChangedPath): boolean => p.code.includes("D");
/** There is a file: its change and the file itself can be opened. */
const openable = (p: ChangedPath): p is ChangedPath & { path: string } =>
  inProject(p) && !isFolder(p) && !isDeleted(p);

/** A rename or copy as "old → new". */
const fullName = (p: ChangedPath): string =>
  p.from !== null ? `${visible(p.from)} → ${visible(p.display)}` : visible(p.display);

export function ChangeList({ projectId, repo, openDiff, openView, actions = {} }: ChangeListProps) {
  const groups = groupChanges(repo);
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const [all, setAll] = useState(false);
  const { menu, open, close } = useRowMenu<ChangeRow>();
  const limit = all ? total : Math.min(total, LIMIT);
  const roving = useRovingRows(limit);

  /** Null: nothing (outside the project). */
  const primary = (r: ChangeRow): ((keep: boolean) => void) | null => {
    const p = r.entry;
    if (openable(p)) return (keep) => openDiff(p.path, keep);
    if (inProject(p) && isDeleted(p) && !isFolder(p) && openView)
      // Deleted: there is no file to open; its change is a view of its own.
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
        label: "Show in the Files tab",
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
    if (menuOf(r).length > 0) open(r, x, y, back);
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
                  return (
                    <li
                      key={r.key}
                      className={`git__path git__path--${r.group}`}
                      {...rowMenuEvents((x, y, back) => showMenu(r, x, y, back))}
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
                        className={`git__open${run ? "" : " git__open--inert"}`}
                        aria-label={`${visible(p.display)}, ${r.meaning}`}
                        aria-disabled={run ? undefined : true}
                        title={`${fullName(p)} (${r.meaning})${inProject(p) ? "" : "\noutside this project"}`}
                        {...roving.row(i)}
                        {...previewRow((keep) => run?.(keep))}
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
            <Button
              kind="quiet"
              className="button--compact"
              aria-expanded={all}
              onClick={() => setAll((a) => !a)}
            >
              {all ? "Show fewer" : `Show all ${total}`}
            </Button>
          )}
          {repo.more > 0 && (
            <span>
              {total > LIMIT ? " " : ""}
              {repo.more} more not listed
            </span>
          )}
        </p>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          heading={fullName(menu.item.entry)}
          label={`Actions for ${visible(menu.item.entry.display)}`}
          items={menuOf(menu.item)}
          back={menu.back}
          onClose={close}
        />
      )}
    </div>
  );
}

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
