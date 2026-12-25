import type { Commit } from "../../ipc/types";
import { validRepo } from "../../state/documents";
import type { NoticeLevel } from "../../state/notices";
import { stampText } from "../../text/stamp";
import { visible } from "../../text/visible";
import { ageText } from "../../ui/common/age";
import { ContextMenu, rowMenuEvents, useRowMenu, type MenuItem } from "../../ui/ContextMenu";
import { copyWithNotice, openWithNotice } from "../../ui/notify";
import { previewRow } from "../../ui/selection";
import { useRovingRows } from "../../ui/common/useRovingRows";

/** Null when the project's repository has no usable one. */
const githubUrl = (repo: string | null, path: string): string | null =>
  repo !== null && validRepo(repo) ? `https://github.com/${repo}/${path}` : null;
export const commitUrl = (repo: string | null, hash: string): string | null =>
  /^[0-9a-f]{4,64}$/i.test(hash) ? githubUrl(repo, `commit/${hash}`) : null;

/** An entry whose service is missing is left out. */
export interface CommitActions {
  open?(hash: string): void;
  copy?(text: string): Promise<void>;
  openUrl?(url: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
  /** `owner/name`, for "Open on GitHub". */
  github?: string | null;
}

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

interface CommitListProps {
  commits: readonly Commit[];
  label: string;
  /** Absent: the rows open nothing. */
  onOpen?(c: Commit, keep: boolean): void;
  /** None: no menu. */
  menu?(c: Commit, index: number): MenuItem[];
  /** Shown instead of the short hash (a stash's `stash@{n}`). */
  name?(c: Commit, index: number): string | null;
  hashes?: boolean;
}

export function CommitList({
  commits,
  label,
  onOpen,
  menu: menuOf,
  name,
  hashes = false,
}: CommitListProps) {
  const { menu, open, close } = useRowMenu<{ commit: Commit; index: number }>();
  const roving = useRovingRows(commits.length);
  const now = Date.now();

  const showMenu = (c: Commit, index: number, x: number, y: number, back: HTMLElement | null) => {
    if (menuOf && menuOf(c, index).length > 0) open({ commit: c, index }, x, y, back);
  };

  return (
    <>
      <ul className="commits" aria-label={label}>
        {commits.map((c, i) => {
          const when = stampText(c.time * 1000);
          const first = name?.(c, i) ?? (hashes ? c.hash : null);
          return (
            <li
              key={`${i}:${c.hash}`}
              className="commits__item"
              {...(menuOf && rowMenuEvents((x, y, back) => showMenu(c, i, x, y, back)))}
            >
              <button
                type="button"
                className="commits__row"
                title={`${c.hash} · ${visible(c.subject)}\n${visible(c.author)}, ${when}${onOpen ? "\nOpen the commit" : ""}`}
                {...roving.row(i)}
                {...previewRow((keep) => onOpen?.(c, keep))}
              >
                {first !== null && <span className="commits__hash">{visible(first)}</span>}
                <span className="commits__subject">{visible(c.subject)}</span>
                <span className="commits__meta">
                  <span className="commits__author">{visible(c.author)} · </span>
                  {ageText(now - c.time * 1000)}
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
          heading={`${menu.item.commit.hash} · ${visible(menu.item.commit.subject)}`}
          label={`Actions for commit ${menu.item.commit.hash}`}
          items={menuOf(menu.item.commit, menu.item.index)}
          back={menu.back}
          onClose={close}
        />
      )}
    </>
  );
}
