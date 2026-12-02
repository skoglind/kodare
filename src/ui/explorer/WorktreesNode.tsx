// The Explorer's "Worktrees" list (T-UX-02, D-195; TASK-000088, DEC-000039 — a list, no file trees):
// below the project tree, every Git worktree of the project's repository, this project first. A row says the folder's
// name, what is checked out and where it is (".claude/worktrees/a", "../proj-e2e"), with markers only for what
// stands out (this project, main worktree, locked, missing). A click opens the worktree as a project tab (or switches
// to its tab) — its files, terminals and Git are there; this project's row and a missing folder do nothing. Each
// row's menu: open as a project tab, show in Files (a worktree inside the project), reveal in the file manager, copy
// path. Shown once the repository has a linked worktree.
import { useCallback, useState, type KeyboardEvent, type MouseEvent } from "react";
import { toIpcError } from "../../ipc/errors";
import type { Worktree, WorktreeList } from "../../ipc/types";
import {
  checkout,
  hasGroup,
  inProjectTree,
  locationFrom,
  openable,
  orderedWorktrees,
  repositoryName,
  rowLabel,
  worktreeMarkers,
  worktreeName,
} from "../../state/worktrees";
import { ContextMenu, type MenuItem } from "../ContextMenu";
import { Badges } from "./Badges";
import type { ExplorerServices, WorktreeServices } from "./ExplorerHost";
import { iconFor } from "./icons";

export interface WorktreesNodeProps {
  projectId: string;
  /** The project folder (absolute): where each worktree is is said from it. */
  root: string | undefined;
  list: WorktreeList | null;
  services: ExplorerServices;
  worktrees: WorktreeServices;
  /** Reveals a folder of the project tree (a worktree inside the project). */
  onShowInTree(path: string): void;
}

export function WorktreesNode({
  projectId,
  root,
  list,
  services,
  worktrees,
  onShowInTree,
}: WorktreesNodeProps) {
  const [open, setOpen] = useState(true);
  const [menu, setMenu] = useState<{ x: number; y: number; worktree: Worktree } | null>(null);
  const fail = useCallback(
    (what: string, e: unknown) => services.notify(`Could not ${what}: ${toIpcError(e).message}`),
    [services],
  );

  if (!hasGroup(list)) return null;
  const all = orderedWorktrees(list);
  const toggleId = `worktrees-node-${projectId}`;
  const repo = repositoryName(list);

  const menuItems = (w: Worktree): MenuItem[] => {
    const items: MenuItem[] = [
      {
        label: "Open as project tab",
        // The project itself is open already; a worktree that is gone or bare has no folder to open.
        disabled: !openable(w),
        onSelect: () => worktrees.openProject(w.path),
      },
    ];
    if (inProjectTree(w))
      items.push({ label: "Show in Files", onSelect: () => onShowInTree(w.inside!) });
    items.push(
      {
        label: "Reveal in file manager",
        disabled: !w.browsable,
        onSelect: () => {
          const shown =
            w.inside === null
              ? worktrees.reveal(projectId, w.path, "")
              : services.ipc.revealInFileManager(projectId, w.inside);
          shown.catch((e: unknown) => fail(`show ${w.path} in the file manager`, e));
        },
      },
      {
        label: "Copy path",
        onSelect: () =>
          services.ipc
            .clipboardWrite("clipboard", w.path)
            .catch((e: unknown) => fail("copy the path", e)),
      },
    );
    return items;
  };

  return (
    <section className="aiws-node worktrees-node" aria-labelledby={toggleId}>
      <div className="aiws-node__header">
        <button
          type="button"
          id={toggleId}
          className="aiws-node__toggle"
          aria-expanded={open}
          title={repo ? `The Git worktrees of the repository ${repo}` : undefined}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="explorer__twisty" aria-hidden="true">
            {open ? "▾" : "▸"}
          </span>
          <span className="aiws-node__title">Worktrees</span>
          {repo && <span className="aiws-node__name">{repo}</span>}
          <span className="worktrees-node__count">{all.length}</span>
        </button>
      </div>
      {open && (
        <div className="aiws-node__body worktrees-node__body">
          {list?.kind === "worktrees" && list.limited && (
            <p className="aiws-node__note">The repository has more worktrees than are shown.</p>
          )}
          <ul className="worktrees-node__list" aria-label="Worktrees">
            {all.map((w) => (
              <WorktreeRow
                key={w.path}
                root={root}
                worktree={w}
                onOpen={() => worktrees.openProject(w.path)}
                onMenu={(x, y) => setMenu({ x, y, worktree: w })}
              />
            ))}
          </ul>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Worktree ${worktreeName(menu.worktree)}`}
          items={menuItems(menu.worktree)}
          onClose={() => setMenu(null)}
        />
      )}
    </section>
  );
}

interface WorktreeRowProps {
  root: string | undefined;
  worktree: Worktree;
  onOpen(): void;
  onMenu(x: number, y: number): void;
}

function WorktreeRow({ root, worktree: w, onOpen, onMenu }: WorktreeRowProps) {
  const name = worktreeName(w);
  const out = checkout(w);
  const where = locationFrom(root, w.path);
  const canOpen = openable(w);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      onMenu(r.left, r.bottom);
    }
  };
  const onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
    onMenu(e.clientX, e.clientY);
  };
  const action = canOpen
    ? `Open ${name} as a project tab`
    : w.current
      ? "This project"
      : "Its folder is missing";

  return (
    <li className="worktrees-node__item" data-worktree={w.path}>
      <button
        type="button"
        className={`worktrees-node__row${canOpen ? "" : " worktrees-node__row--inert"}`}
        aria-label={rowLabel(w, root)}
        aria-current={w.current ? "true" : undefined}
        aria-disabled={canOpen ? undefined : true}
        title={`${action}\n${w.path}`}
        onClick={canOpen ? onOpen : undefined}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
      >
        <img
          className="explorer__icon"
          src={iconFor(name, "dir", false)}
          alt=""
          width={16}
          height={16}
        />
        <span className="worktrees-node__text">
          <span className="worktrees-node__line">
            <span className="worktrees-node__name">{name}</span>
            <Badges badges={worktreeMarkers(w)} />
          </span>
          <span className="worktrees-node__line worktrees-node__detail" aria-hidden="true">
            <span
              className={`worktrees-node__checkout${out.branch ? " worktrees-node__checkout--branch" : ""}`}
            >
              {out.text}
            </span>
            {where !== "" && <span className="worktrees-node__where">{where}</span>}
          </span>
        </span>
      </button>
    </li>
  );
}
