// A list of what is going on, no file trees; a click opens the row's menu. Shown once the repository has a linked
// worktree.
import { Twisty } from "../common/Twisty";
import { useCallback, useState, type KeyboardEvent, type MouseEvent } from "react";
import { useAgent } from "../../state/agents";
import { isFlag } from "../../state/keptView";
import { useKept } from "../useKept";
import { toIpcError } from "../../ipc/errors";
import type { Worktree, WorktreeList } from "../../ipc/types";
import {
  checkout,
  cleanable,
  cleanUpLine,
  hasGroup,
  inProjectTree,
  locationFrom,
  orderedWorktrees,
  repositoryName,
  rowLabel,
  worktreeMarkers,
  worktreeName,
} from "../../state/worktrees";
import { visible } from "../../text/visible";
import { ContextMenu, isMenuKey, useRowMenu, type MenuItem } from "../ContextMenu";
import { DeliverLine } from "../integration/DeliverLine";
import { deliveredText } from "../integration/initDelivery";
import { selectableRow } from "../selection";
import { Badges } from "./Badges";
import type { ExplorerServices, WorktreeServices } from "./ExplorerHost";
import { iconFor } from "./icons";

interface WorktreesNodeProps {
  projectId: string;
  /** Absolute: where each worktree is is said from it. */
  root: string | undefined;
  list: WorktreeList | null;
  services: ExplorerServices;
  worktrees: WorktreeServices;
  /** For a worktree inside the project. */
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
  const [open, setOpen] = useKept(projectId, "worktrees.open", isFlag, true);
  const { menu, open: openMenu, close: closeMenu } = useRowMenu<Worktree>();
  const agent = useAgent(projectId).name;
  const [cleaning, setCleaning] = useState<Worktree | null>(null);
  const fail = useCallback(
    (what: string, e: unknown) => services.notify(`Could not ${what}: ${toIpcError(e).message}`),
    [services],
  );

  if (!hasGroup(list)) return null;
  const all = orderedWorktrees(list);
  const toggleId = `worktrees-node-${projectId}`;
  const repo = repositoryName(list);

  const menuItems = (w: Worktree): MenuItem[] => {
    const items: MenuItem[] = [];
    if (inProjectTree(w))
      items.push({ label: "Show in the Files tab", onSelect: () => onShowInTree(w.inside!) });
    items.push(
      {
        label: "Show in file manager",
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
    if (worktrees.claude && cleanable(w))
      items.push({ label: `Ask ${agent} to clean up…`, onSelect: () => setCleaning(w) });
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
          onClick={() => setOpen((o) => !o)}
        >
          <Twisty open={open} />
          <span className="aiws-node__title">Worktrees</span>
          {repo && <span className="aiws-node__name">{repo}</span>}
          <span className="worktrees-node__count">{all.length}</span>
        </button>
      </div>
      {open && (
        <div className="aiws-node__body worktrees-node__body">
          {list?.kind === "worktrees" && list.limited && (
            <p className="aiws-node__note">Not all worktrees are shown</p>
          )}
          <ul className="worktrees-node__list" aria-label="Worktrees">
            {all.map((w) => (
              <WorktreeRow
                key={w.path}
                root={root}
                worktree={w}
                menuOpen={menu?.item === w}
                onMenu={(x, y, row) => openMenu(w, x, y, row)}
                onCloseMenu={closeMenu}
              />
            ))}
          </ul>
        </div>
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`Worktree ${worktreeName(menu.item)}`}
          items={menuItems(menu.item)}
          back={menu.back}
          toggle={menu.back}
          onClose={closeMenu}
        />
      )}
      {cleaning && worktrees.claude && (
        <DeliverLine
          tone="info"
          title={`Ask ${agent} to clean up ${visible(worktreeName(cleaning))}?`}
          projectId={projectId}
          init={worktrees.claude}
          line={cleanUpLine(cleaning.path)}
          path={cleaning.path}
          onClose={() => setCleaning(null)}
          onDone={(how) => {
            setCleaning(null);
            services.notify(deliveredText(how, projectId), "success");
          }}
        />
      )}
    </section>
  );
}

interface WorktreeRowProps {
  root: string | undefined;
  worktree: Worktree;
  menuOpen: boolean;
  onMenu(x: number, y: number, row: HTMLElement): void;
  onCloseMenu(): void;
}

function WorktreeRow({ root, worktree: w, menuOpen, onMenu, onCloseMenu }: WorktreeRowProps) {
  const name = worktreeName(w);
  const out = checkout(w);
  const where = locationFrom(root, w.path);
  const below = (row: HTMLElement) => {
    const r = row.getBoundingClientRect();
    onMenu(r.left, r.bottom, row);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!isMenuKey(e)) return;
    e.preventDefault();
    below(e.currentTarget);
  };
  const onContextMenu = (e: MouseEvent<HTMLButtonElement>) => {
    e.preventDefault();
    onMenu(e.clientX, e.clientY, e.currentTarget);
  };
  return (
    <li className="worktrees-node__item" data-worktree={w.path}>
      <button
        type="button"
        className="worktrees-node__row"
        aria-label={rowLabel(w, root)}
        aria-current={w.current ? "true" : undefined}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        title={w.path}
        {...selectableRow((e) => (menuOpen ? onCloseMenu() : below(e.currentTarget)))}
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
