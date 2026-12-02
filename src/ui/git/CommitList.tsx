// A list of commits (T-INV-36; first the Changelog's, T-INV-44): one line per commit — an optional name (a stash's
// `stash@{n}`) or the short hash, the subject, then author and age dimmed; the hash, author and absolute time in the
// tooltip. The list is one tab stop (arrows, Home, End move between rows); Enter or a click opens the commit; the
// context menu (right click, the Menu key or Shift+F10) offers the caller's entries and gives the focus back to the
// row it was opened from (T-UX-01). The Changelog, the Git widget (unpushed commits, stashes) and the history
// document draw it.
import { useRef, useState, type KeyboardEvent } from "react";
import { toIpcError } from "../../ipc/errors";
import type { Commit } from "../../ipc/types";
import { validRepo } from "../../state/documents";
import type { NoticeLevel } from "../../state/notices";
import { visible } from "../../widgets/git/visible";
import { ageText } from "../../widgets/WidgetFrame";
import { ContextMenu, type MenuItem } from "../ContextMenu";
import { selectableRow } from "../selection";

const pad = (n: number) => String(n).padStart(2, "0");
/** "YYYY-MM-DD HH:MM", local time (the tooltips' absolute time, D-196). */
export const dateTime = (ms: number): string => {
  const t = new Date(ms);
  return `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(t.getHours())}:${pad(t.getMinutes())}`;
};

/** A GitHub page of the project's repository, when it has a usable one. */
const githubUrl = (repo: string | null, path: string): string | null =>
  repo !== null && validRepo(repo) ? `https://github.com/${repo}/${path}` : null;
export const commitUrl = (repo: string | null, hash: string): string | null =>
  /^[0-9a-f]{4,64}$/i.test(hash) ? githubUrl(repo, `commit/${hash}`) : null;
export const releaseUrl = (repo: string | null, tag: string): string | null =>
  githubUrl(repo, `releases/tag/${encodeURIComponent(tag)}`);

/** What the common commit menu entries need; an entry whose service is missing is left out. */
export interface CommitActions {
  /** Opens the commit document. */
  open?(hash: string): void;
  copy?(text: string): Promise<void>;
  openUrl?(url: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  /** The project's github.com repository (`owner/name`) for "Open on GitHub". */
  github?: string | null;
}

/** Copies `text` and says so (a notice with its level). */
export function copyWithNotice(actions: CommitActions, text: string, what: string): void {
  actions.copy?.(text).then(
    () => actions.notify?.(`Copied ${what}.`, "info"),
    (e: unknown) => actions.notify?.(`Could not copy ${what}: ${toIpcError(e).message}`, "error"),
  );
}

/** Opens a link, or says why it could not. */
export function openWithNotice(actions: CommitActions, url: string): void {
  actions
    .openUrl?.(url)
    .catch((e: unknown) =>
      actions.notify?.(`Could not open the link: ${toIpcError(e).message}`, "error"),
    );
}

/** The menu of a commit row: open the commit, copy its hash and subject, open it on GitHub. */
export function commitMenu(c: Commit, actions: CommitActions): MenuItem[] {
  const items: MenuItem[] = [];
  if (actions.open) items.push({ label: "Open commit", onSelect: () => actions.open!(c.hash) });
  if (actions.copy)
    items.push(
      {
        label: "Copy hash",
        onSelect: () => copyWithNotice(actions, c.hash, `the hash ${c.hash}`),
      },
      {
        label: "Copy subject",
        onSelect: () => copyWithNotice(actions, c.subject, "the subject"),
      },
    );
  const url = commitUrl(actions.github ?? null, c.hash);
  if (url !== null && actions.openUrl)
    items.push({ label: "Open on GitHub", onSelect: () => openWithNotice(actions, url) });
  return items;
}

export interface CommitListProps {
  commits: readonly Commit[];
  /** The list's accessible name. */
  label: string;
  /** Opens a commit (Enter, a click); absent: the rows open nothing. */
  onOpen?(c: Commit, index: number): void;
  /** The row's context menu entries (none: no menu). */
  menu?(c: Commit, index: number): MenuItem[];
  /** A name shown first instead of the short hash (a stash's `stash@{n}`); absent: the hash when `hashes`. */
  name?(c: Commit, index: number): string | null;
  /** Show the short hash first. */
  hashes?: boolean;
  /** What opening a row does, for its tooltip ("Open the commit"). */
  openTitle?: string;
}

interface Menu {
  x: number;
  y: number;
  commit: Commit;
  index: number;
  back: HTMLElement | null;
}

export function CommitList({
  commits,
  label,
  onOpen,
  menu: menuOf,
  name,
  hashes = false,
  openTitle = "Open the commit",
}: CommitListProps) {
  const [current, setCurrent] = useState(0);
  const [menu, setMenu] = useState<Menu | null>(null);
  const rows = useRef<(HTMLButtonElement | null)[]>([]);
  const at = Math.min(current, Math.max(0, commits.length - 1));
  const now = Date.now();

  const showMenu = (c: Commit, index: number, x: number, y: number, back: HTMLElement | null) => {
    if (menuOf && menuOf(c, index).length > 0) setMenu({ x, y, commit: c, index, back });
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

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number, c: Commit) => {
    const row = rows.current[i];
    if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
      e.preventDefault();
      if (!row) return;
      const r = row.getBoundingClientRect();
      showMenu(c, i, r.left, r.bottom, row);
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    const to: Record<string, number> = {
      ArrowDown: Math.min(commits.length - 1, i + 1),
      ArrowUp: Math.max(0, i - 1),
      Home: 0,
      End: commits.length - 1,
    };
    const next = to[e.key];
    if (next === undefined) return;
    e.preventDefault();
    setCurrent(next);
    rows.current[next]?.focus();
  };

  return (
    <>
      <ul className="commits" aria-label={label}>
        {commits.map((c, i) => {
          const when = dateTime(c.time * 1000);
          const first = name?.(c, i) ?? (hashes ? c.hash : null);
          return (
            <li
              key={`${i}:${c.hash}`}
              className="commits__item"
              onContextMenu={(e) => {
                if (!menuOf) return;
                e.preventDefault();
                const keyboard = e.clientX === 0 && e.clientY === 0;
                const row = rows.current[i] ?? null;
                const r = e.currentTarget.getBoundingClientRect();
                showMenu(c, i, keyboard ? r.left : e.clientX, keyboard ? r.bottom : e.clientY, row);
              }}
            >
              <button
                type="button"
                ref={(b) => {
                  rows.current[i] = b;
                }}
                className="commits__row"
                tabIndex={i === at ? 0 : -1}
                title={`${c.hash} — ${visible(c.subject)}\n${visible(c.author)}, ${when}${onOpen ? `\n${openTitle}` : ""}`}
                onFocus={() => setCurrent(i)}
                onKeyDown={(e) => onKeyDown(e, i, c)}
                {...selectableRow(() => onOpen?.(c, i))}
              >
                {first !== null && <span className="commits__hash">{visible(first)}</span>}
                <span className="commits__subject">{visible(c.subject)}</span>
                <span className="commits__meta">
                  {visible(c.author)} · {ageText(now - c.time * 1000)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {menu && menuOf && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          heading={`${menu.commit.hash}: ${visible(menu.commit.subject)}`}
          label={`Actions for commit ${menu.commit.hash}`}
          items={menuOf(menu.commit, menu.index)}
          onClose={closeMenu}
        />
      )}
    </>
  );
}
