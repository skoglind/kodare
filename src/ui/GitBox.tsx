import type { Commit, RepoStatus } from "../ipc/types";
import { OPERATION_TEXT, uncommittedText } from "../state/gitText";
import { upstreamState } from "../state/upstream";
import { visible } from "../text/visible";
import { ageText, useNow } from "./common/age";
import { Button } from "./common/Button";

const at = (seconds: number, now: number) => ageText(Math.max(0, now - seconds * 1000));

/** `behind` is as of the last fetch: Kodare never asks the remote itself. */
export function GitBox({
  repo: r,
  stale,
  onShow,
}: {
  repo: RepoStatus;
  stale: boolean;
  onShow?: (keyboard: boolean) => void;
}) {
  const now = useNow(true);
  const upstream = upstreamState(r);
  const commit: Commit | null = r.lastCommit;
  return (
    <>
      <dl className="status-box__facts facts">
        <dt>Branch</dt>
        <dd>
          {r.branch !== null ? visible(r.branch) : `None, detached at ${r.head ?? "?"}`}
          {r.operation !== null && (
            <span className="status-box__warning"> · {OPERATION_TEXT[r.operation]}</span>
          )}
        </dd>
        {r.branch !== null && (
          <>
            <dt>Remote</dt>
            <dd>
              {upstream === null ? (
                "Up to date"
              ) : (
                <span className={`status-box__${upstream.tone}`}>
                  {upstream.text.replace(/^./, (c) => (r.upstream === null ? c.toUpperCase() : c))}
                </span>
              )}
              {r.upstream !== null && r.behind !== null && (
                <span className="status-box__more">
                  {visible(r.upstream)}
                  {r.fetchedAt !== null && `, fetched ${at(r.fetchedAt, now)}`}
                </span>
              )}
            </dd>
          </>
        )}
        <dt>Changes</dt>
        <dd>
          {uncommittedText(r) ?? "None"}
          {r.untrackedSkipped && <span className="status-box__more">New files not counted</span>}
        </dd>
        <dt>Commit</dt>
        <dd>
          {commit === null ? (
            "None yet"
          ) : (
            <>
              <code>{commit.hash}</code> {visible(commit.subject)}
              <span className="status-box__more">
                {visible(commit.author)}, {at(commit.time, now)}
              </span>
            </>
          )}
        </dd>
      </dl>
      {stale && <p className="status-box__note">Could not refresh</p>}
      {onShow && (
        <div className="status-box__actions">
          <Button onClick={(e) => onShow(e.detail === 0)}>Show in Widgets</Button>
        </div>
      )}
    </>
  );
}
