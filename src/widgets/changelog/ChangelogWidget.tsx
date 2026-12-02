// The Changelog widget (REQ-CHG-01, REQ-WS-06; AC-M12-05, AC-M12-06; T-M12-03): the commits since the most recent tag
// reachable from HEAD (all commits, at most 200, when there is no tag), from Git. The curated
// `<aiws>/changelog/changelog.md` is not linked here (D-094): it opens from Files, as the worklog does.
// T-INV-44 (WA-31..34, DEC-000014 `changelog_scope`, D-196):
// - a release picker: "Unreleased" or one of the tags reachable from HEAD (that release's commits since the tag before
//   it); right after a release the empty list offers the release itself; a picked release links to GitHub;
// - one line per commit (subject, then author and age, dimmed), the hash and the absolute time in the tooltip;
// - the commits are one tab stop (arrow keys, Home, End); the context menu (right click, the Menu key or Shift+F10)
//   opens the commit, copies the hash or the subject and opens the commit on GitHub. The menu gives the focus back to
//   the row it was opened from.
// - a Git failure is the source's error: the list read before stays, marked stale (WA-32).
// T-INV-36 (D-228): Enter or a click opens the commit document (message, files, each file's change in that commit).
import { useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../../ipc/errors";
import type { ChangelogView } from "../../ipc/types";
import { commitView } from "../../state/documents";
import type { NoticeLevel } from "../../state/notices";
import type { Source } from "../../state/sources";
import { CommitList, commitMenu, releaseUrl } from "../../ui/git/CommitList";
import { visible } from "../git/visible";
import { gitMissingText, NOT_REPOSITORY_TEXT } from "../states";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { ageText } from "../WidgetFrame";

export { commitUrl, releaseUrl } from "../../ui/git/CommitList";

/** The release shown per project (null or none: the unreleased commits); the source reads it. */
export type ReleaseChoice = StoreApi<{ byProject: Record<string, string | null> }>;
export const createReleaseChoice = (): ReleaseChoice =>
  createStore<{ byProject: Record<string, string | null> }>(() => ({ byProject: {} }));

export interface ChangelogServices {
  /** The release picked per project (shared with the source, which reads it). */
  release: ReleaseChoice;
  copy?(text: string): Promise<void>;
  openUrl?(url: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const commitsText = (n: number, more: boolean) =>
  `${n}${more ? "+" : ""} ${n === 1 && !more ? "commit" : "commits"}`;

/** The sentence naming what the list shows (REQ-WS-06: the source is said beside it). */
export function rangeText(data: ChangelogView): string {
  if (data.git.kind !== "commits") return "";
  const { commits, more, tag } = data.git;
  const n = commitsText(commits.length, more);
  const since = tag !== null ? visible(tag) : null;
  if (data.release !== null) {
    const release = visible(data.release);
    return since !== null
      ? `${release}: ${n} since ${since}`
      : `${release}: ${n}, the first release`;
  }
  if (since === null)
    return `No tag yet: ${more ? "the last " : ""}${plural(commits.length, "commit", "commits")}`;
  return commits.length === 0 ? `No commits since ${since}` : `${n} since ${since}`;
}

function ChangelogBody({
  projectId,
  data,
  openView,
  services,
  source,
}: WidgetBodyProps<ChangelogView> & {
  services?: ChangelogServices;
  source: Source<ChangelogView>;
}) {
  const choice = services?.release ?? NO_CHOICE;
  const chosen = useStore(choice, (s) => s.byProject[projectId] ?? null);
  const state = useSyncExternalStore(source.store.subscribe, source.store.getState);
  const git = data.git;
  if (git.kind === "gitMissing")
    return <p className="widget__note">{gitMissingText("the commits")}</p>;
  if (git.kind === "notRepository") return <p className="widget__note">{NOT_REPOSITORY_TEXT}</p>;
  const now = Date.now();
  const choose = (tag: string | null) => {
    choice.setState((s) => ({ byProject: { ...s.byProject, [projectId]: tag } }));
    source.trigger();
  };
  const pickerId = `changelog-${projectId}-range`;
  const release = data.release;
  const releaseLink = release !== null ? releaseUrl(data.github, release) : null;
  // The picked range is being read (the list below is still the one before).
  const reading = chosen !== release && state.loading;
  // Right after a release: nothing is unreleased, the release itself is one choice away (WA-33).
  const justReleased =
    release === null && git.tag !== null && git.commits.length === 0 && services !== undefined;
  // The picker offers the tags read; a picked tag that is no longer among them stays until another is picked.
  const options = data.tags.map((t) => t.name);
  if (chosen !== null && !options.includes(chosen)) options.unshift(chosen);
  return (
    <div className="changelog">
      {services && (options.length > 0 || release !== null) && (
        <div className="changelog__bar">
          <label className="changelog__picker" htmlFor={pickerId}>
            Show
          </label>
          <select
            id={pickerId}
            className="changelog__select"
            value={chosen ?? ""}
            onChange={(e) => choose(e.target.value === "" ? null : e.target.value)}
          >
            <option value="">Unreleased</option>
            {options.map((name) => {
              const tag = data.tags.find((t) => t.name === name);
              return (
                <option key={name} value={name}>
                  {visible(name)}
                  {tag ? ` (${ageText(now - tag.time * 1000)})` : ""}
                </option>
              );
            })}
          </select>
          {releaseLink !== null && services.openUrl && (
            <button
              type="button"
              className="changelog__link"
              title={`Open the release ${visible(release!)} on GitHub`}
              onClick={() =>
                services.openUrl!(releaseLink).catch((e: unknown) =>
                  services.notify?.(`Could not open the link: ${toIpcError(e).message}`, "error"),
                )
              }
            >
              Release on GitHub
            </button>
          )}
        </div>
      )}
      <p className="changelog__range">
        {rangeText(data)} <span className="changelog__source">· from Git</span>
      </p>
      {reading && (
        <p className="widget__note" role="status">
          Reading {chosen !== null ? visible(chosen) : "the unreleased commits"}…
        </p>
      )}
      {justReleased && (
        <p className="widget__note">
          <button type="button" className="changelog__show" onClick={() => choose(git.tag)}>
            Show what went into {visible(git.tag!)}
          </button>
        </p>
      )}
      {git.commits.length > 0 && (
        <CommitList
          // A new range starts at its first row.
          key={`${release ?? ""}`}
          commits={git.commits}
          label="Commits"
          onOpen={openView ? (c) => openView(commitView(c.hash)) : undefined}
          menu={(c) =>
            commitMenu(c, {
              open: openView ? (hash) => openView(commitView(hash)) : undefined,
              copy: services?.copy,
              openUrl: services?.openUrl,
              notify: services?.notify,
              github: data.github,
            })
          }
        />
      )}
    </div>
  );
}

const NO_CHOICE = createReleaseChoice();

export const changelogWidget = (
  source: (projectId: string) => Source<ChangelogView> | null,
  services?: ChangelogServices,
): WidgetDefinition =>
  defineWidget<ChangelogView>({
    id: "changelog",
    title: "Changelog",
    source,
    // The unreleased commits only: a release's commits are history, not something pending (WA-34).
    count: (d) =>
      d.release === null && d.git.kind === "commits" ? d.git.commits.length || null : null,
    emptyText: "",
    // The frame shows a body only over a source; null only if the session ended meanwhile.
    Body: (props) => {
      const shown = source(props.projectId);
      return shown && <ChangelogBody {...props} services={services} source={shown} />;
    },
  });
