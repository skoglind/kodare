// The Changelog widget (REQ-CHG-01, REQ-WS-06; AC-M12-05, AC-M12-06; T-M12-03): "Verified – Git" lists the commits
// since the most recent tag reachable from HEAD (all commits, at most 200, when there is no tag). The curated
// `<aiws>/changelog/changelog.md` is no longer linked here (D-094): it opens from Files, as the worklog does.
import type { ChangelogView } from "../../ipc/types";
import { createSource, type Source } from "../../state/sources";
import { visible } from "../git/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { timeText } from "../activity/stream";

function ChangelogBody({ data }: WidgetBodyProps<ChangelogView>) {
  const now = new Date();
  const git = data.git;
  return (
    <div className="changelog">
      <section className="changelog__part" aria-label="Verified – Git">
        <h4 className="changelog__heading">Verified – Git</h4>
        {data.gitError !== null ? (
          <p className="widget__note widget__note--error">Git: {visible(data.gitError)}</p>
        ) : git === null || git.kind === "gitMissing" ? (
          <p className="widget__note">Git was not found: no commits shown.</p>
        ) : git.kind === "notRepository" ? (
          <p className="widget__note">This folder is not in a Git repository.</p>
        ) : (
          <>
            <p className="widget__note">
              {git.tag !== null
                ? `${git.commits.length}${git.more ? "+" : ""} commit${git.commits.length === 1 ? "" : "s"} since ${visible(git.tag)}`
                : `No tag yet: ${git.more ? "the last " : ""}${git.commits.length} commit${git.commits.length === 1 ? "" : "s"}`}
            </p>
            {git.commits.length > 0 && (
              <ul className="activity__list" aria-label="Commits">
                {git.commits.map((c, i) => (
                  <li key={`${i}:${c.hash}`} className="activity__row activity__row--git">
                    <span className="git__hash">{c.hash}</span>
                    <span className="activity__time">{timeText(c.time * 1000, false, now)}</span>
                    <span className="activity__text">
                      {visible(c.subject)} — {visible(c.author)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </section>
    </div>
  );
}

/** Used for a project that is not open (never shown: the panel shows open projects only). */
const NO_SOURCE: Source<ChangelogView> = createSource<ChangelogView>({
  fetch: () => new Promise<ChangelogView>(() => undefined),
  interval: null,
});

export const changelogWidget = (
  source: (projectId: string) => Source<ChangelogView> | null,
): WidgetDefinition =>
  defineWidget<ChangelogView>({
    id: "changelog",
    title: "Changelog",
    source: (projectId) => source(projectId) ?? NO_SOURCE,
    count: (d) => (d.git?.kind === "commits" ? d.git.commits.length || null : null),
    emptyText: "",
    Body: ChangelogBody,
  });
