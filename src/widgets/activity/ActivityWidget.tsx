// The Activity widget (REQ-ACT-01, -02, -04, REQ-WS-06; AC-M12-03, -04, -06; T-M12-02): one chronological stream
// of what verifiably happened in the project — Git commits, Kodare's own actions, Claude Code session observations —
// each row with its source and time. One choice shows all sources or one of them, each with its count (F14-15). The
// worklog is authored text: it is never merged into the stream (and no longer linked here, F14-15). Without an AI
// workspace the stream still shows Git and Kodare's events.
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ActivityView } from "../../ipc/types";
import { createSource, type Source } from "../../state/sources";
import { decisionViewOf } from "../../state/documents";
import { visible } from "../git/visible";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { SOURCE_LABELS, streamRows, streamStart, timeText, type StreamSource } from "./stream";

/** Rows shown at most (the stream holds up to 100 commits and 1000 events). */
export const MAX_ROWS = 300;

const SOURCES: StreamSource[] = ["git", "kodare", "session"];
type Shown = StreamSource | "all";
type Choice = StoreApi<Record<string, Shown>>;

function gitNote(data: ActivityView): string | null {
  if (data.gitError !== null) return `Git: ${visible(data.gitError)}`;
  if (data.git?.kind === "notRepository") return "Not in a Git repository: no commits shown.";
  if (data.git?.kind === "gitMissing") return "Git was not found: no commits shown.";
  return null;
}

/** Used for a project that is not open (never shown: the panel shows open projects only). */
const NO_SOURCE: Source<ActivityView> = createSource<ActivityView>({
  fetch: () => new Promise<ActivityView>(() => undefined),
  interval: null,
});

export function activityWidget(
  source: (projectId: string) => Source<ActivityView> | null,
): WidgetDefinition {
  // The source shown per project, for this run of Kodare.
  const choice: Choice = createStore<Record<string, Shown>>(() => ({}));
  const choose = (projectId: string, s: Shown) =>
    choice.setState((all) => ({ ...all, [projectId]: s }));

  function ActivityBody({ projectId, data, openFile, openView }: WidgetBodyProps<ActivityView>) {
    const shown = useStore(choice, (s) => s[projectId]) ?? "all";
    const all = streamRows(data);
    const count = (s: Shown) =>
      s === "all" ? all.length : all.filter((r) => r.source === s).length;
    const rows = (shown === "all" ? all : all.filter((r) => r.source === shown)).slice(0, MAX_ROWS);
    const note = gitNote(data);
    const now = new Date();
    return (
      <div className="activity">
        <div className="activity__filter" role="radiogroup" aria-label="Show">
          {(["all", ...SOURCES] as Shown[]).map((s) => (
            <button
              key={s}
              type="button"
              role="radio"
              className="activity__choice"
              aria-checked={shown === s}
              onClick={() => choose(projectId, s)}
            >
              {s === "all" ? "All" : SOURCE_LABELS[s]}
              <span className="activity__count">{count(s)}</span>
            </button>
          ))}
        </div>
        {note !== null && <p className="widget__note">{note}</p>}
        {streamStart(data) !== null && (
          <p className="widget__note">
            Since {timeText(streamStart(data)!, false, now)}: the last{" "}
            {data.git?.kind === "commits" ? data.git.commits.length : 0} commits and what happened
            since.
          </p>
        )}
        {data.otherVersion > 0 && (
          <p className="widget__note">
            {data.otherVersion} stored {data.otherVersion === 1 ? "event is" : "events are"} from
            another version of Kodare and not shown.
          </p>
        )}
        {data.skipped > 0 && (
          <p className="widget__note widget__note--error">
            {data.skipped === 1
              ? "1 stored activity line could not be read and is skipped."
              : `${data.skipped} stored activity lines could not be read and are skipped.`}
          </p>
        )}
        {rows.length === 0 ? (
          <p className="widget__note">No activity yet.</p>
        ) : (
          <ul className="activity__list" aria-label="Activity">
            {rows.map((r) => (
              <li key={r.key} className={`activity__row activity__row--${r.source}`}>
                <span className="activity__source">{SOURCE_LABELS[r.source]}</span>
                <span
                  className="activity__time"
                  title={r.observed ? "When Kodare observed it, not the exact time" : undefined}
                >
                  {timeText(r.ts, r.observed, now)}
                </span>
                <span className="activity__text">
                  {r.ref !== null && <span className="git__hash">{r.ref} </span>}
                  {r.path !== null ? (
                    <button
                      type="button"
                      className="activity__open"
                      title="Open the file"
                      onClick={() => openFile(r.path!)}
                    >
                      {r.text}
                    </button>
                  ) : r.decision !== null && openView ? (
                    <button
                      type="button"
                      className="activity__open"
                      title="Open the decision"
                      onClick={() => openView(decisionViewOf(r.decision!))}
                    >
                      {r.text}
                    </button>
                  ) : (
                    r.text
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return defineWidget<ActivityView>({
    id: "activity",
    title: "Activity",
    source: (projectId) => source(projectId) ?? NO_SOURCE,
    emptyText: "",
    Body: ActivityBody,
  });
}
