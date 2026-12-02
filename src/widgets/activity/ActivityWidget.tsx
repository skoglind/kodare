// The Activity widget (REQ-ACT-01, -02, -04, REQ-WS-06; AC-M12-03, -04, -06; T-M12-02): one chronological stream
// of what verifiably happened in the project — Git commits, Kodare's own actions, Claude Code session observations —
// each row with its time and, when all sources are shown, its source. One choice shows all sources or one of them,
// each with its count (F14-15). The worklog is authored text: it is never merged into the stream (and no longer
// linked here, F14-15). Without an AI workspace the stream still shows Git and Kodare's events.
//
// T-INV-54 (WB-14..17, DEC-000014 `activity_events`, D-196): Kodare's events include decisions created and closed,
// GitHub replies and resolves, Jira comments and transitions and Explorer renames, moves and trashes. Rows are grouped
// under day headings ("Today", "Yesterday", "Thursday 26 November"), with relative times today and the absolute time
// in the tooltip. A run of one session's state changes is one row ("busy ⇄ idle ×12, now idle"), which opens to show
// them. At most MAX_ROWS rows are shown, and the rest is said. The source choice is kept in project.json. The list is
// one tab stop: the arrow keys, Home and End move between rows, Enter (or a click) opens what the row names (a file,
// a commit, a decision, a pull request, a Jira issue) or opens / closes a fold (also → / ←); the context menu (right
// click, the Menu key or Shift+F10) opens and copies, and gives the focus back to its row (T-UX-01).
import { useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { toIpcError } from "../../ipc/errors";
import type { ActivityView } from "../../ipc/types";
import type { Source } from "../../state/sources";
import { commitView, decisionViewOf, githubPrView, type ViewId } from "../../state/documents";
import type { NoticeLevel } from "../../state/notices";
import { ContextMenu, type MenuItem } from "../../ui/ContextMenu";
import { selectableRow } from "../../ui/selection";
import { visible } from "../git/visible";
import { gitMissingText, NOT_REPOSITORY_TEXT } from "../states";
import { defineWidget, type WidgetBodyProps, type WidgetDefinition } from "../registry";
import { SegmentedChoice } from "../SegmentedChoice";
import { useNow } from "../WidgetFrame";
import {
  byDay,
  copyOf,
  dayHeading,
  foldSessions,
  openWord,
  rowTime,
  SOURCE_LABELS,
  streamRows,
  streamStart,
  timeText,
  type RowTarget,
  type StreamRow,
  type StreamSource,
} from "./stream";

/** Rows shown at most (the stream holds up to 100 commits and 1000 events per source). */
export const MAX_ROWS = 300;

const SOURCES: StreamSource[] = ["git", "kodare", "session"];
export type Shown = StreamSource | "all";

/** A saved choice as a choice: anything unknown (an edited project.json) is all. */
export const shownOf = (saved: string | null | undefined): Shown =>
  SOURCES.includes(saved as StreamSource) ? (saved as StreamSource) : "all";

/** Where the source choice is kept per project (project.json in the app); without it, for this run only. */
export interface ActivityChoice {
  get(projectId: string): string | null | undefined;
  set(projectId: string, shown: Shown): void;
  subscribe(listener: () => void): () => void;
}

export interface ActivityServices {
  choice?: ActivityChoice;
  /** Copies text to the clipboard (the rows' menu); without it the menu has no Copy entries. */
  copy?(text: string): Promise<void>;
  notify?(text: string, level?: NoticeLevel): void;
}

function gitNote(data: ActivityView): string | null {
  if (data.gitError !== null) return `Git: ${visible(data.gitError)}`;
  if (data.git?.kind === "notRepository") return `${NOT_REPOSITORY_TEXT} No commits are shown.`;
  if (data.git?.kind === "gitMissing") return gitMissingText("the commits");
  return null;
}

/** The choice kept for this run only (tests, no project store). */
function memoryChoice(): ActivityChoice {
  const byProject = new Map<string, Shown>();
  const listeners = new Set<() => void>();
  return {
    get: (id) => byProject.get(id),
    set: (id, shown) => {
      byProject.set(id, shown);
      listeners.forEach((l) => l());
    },
    subscribe: (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

/** A row as the list shows it: a fold's members follow it while it is open. */
interface Line {
  row: StreamRow;
  member: boolean;
}

interface Menu {
  x: number;
  y: number;
  row: StreamRow;
  back: HTMLElement | null;
}

export function activityWidget(
  source: (projectId: string) => Source<ActivityView> | null,
  services: ActivityServices = {},
): WidgetDefinition {
  const choice = services.choice ?? memoryChoice();

  function ActivityBody({ projectId, data, openFile, openView }: WidgetBodyProps<ActivityView>) {
    const saved = useSyncExternalStore(choice.subscribe, () => choice.get(projectId));
    const shown = shownOf(saved);
    const nowMs = useNow(true);
    const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
    const [current, setCurrent] = useState(0);
    const [menu, setMenu] = useState<Menu | null>(null);
    const buttons = useRef<(HTMLButtonElement | null)[]>([]);

    const all = streamRows(data);
    const count = (s: Shown) =>
      s === "all" ? all.length : all.filter((r) => r.source === s).length;
    const folded = foldSessions(shown === "all" ? all : all.filter((r) => r.source === shown));
    const rows = folded.slice(0, MAX_ROWS);
    const hidden = folded.length - rows.length;
    const days = byDay(rows);
    const lines: Line[] = rows.flatMap((row) => [
      { row, member: false },
      ...(row.folded && open.has(row.key) ? row.folded.map((m) => ({ row: m, member: true })) : []),
    ]);
    const at = Math.min(current, Math.max(0, lines.length - 1));
    const note = gitNote(data);
    const start = streamStart(data);

    const go = (target: RowTarget) => {
      switch (target.kind) {
        case "file":
          openFile(target.path);
          return;
        case "commit":
          return openView?.(commitView(target.hash));
        case "decision":
          return openView?.(decisionViewOf(target.id));
        case "pr":
          return openView?.(githubPrView(target.repo, target.number));
        case "jira":
          return openView?.(`jira:${target.key}` as ViewId);
      }
    };
    /** Whether the row's target can be opened here (a view needs `openView`). */
    const opens = (row: StreamRow): RowTarget | null =>
      row.target !== null && (row.target.kind === "file" || openView) ? row.target : null;
    const toggle = (key: string, to?: boolean) =>
      setOpen((s) => {
        const next = new Set(s);
        if (to ?? !s.has(key)) next.add(key);
        else next.delete(key);
        return next;
      });
    const activate = (row: StreamRow) => {
      if (row.folded) toggle(row.key);
      else {
        const target = opens(row);
        if (target) go(target);
      }
    };

    const copy = (text: string, what: string) =>
      services.copy?.(text).then(
        () => services.notify?.(`Copied ${what}.`, "info"),
        (e: unknown) =>
          services.notify?.(`Could not copy ${what}: ${toIpcError(e).message}`, "error"),
      );
    const menuOf = (row: StreamRow): MenuItem[] => {
      const items: MenuItem[] = [];
      const target = opens(row);
      if (row.folded)
        items.push({
          label: open.has(row.key) ? "Hide the changes" : "Show the changes",
          onSelect: () => toggle(row.key),
        });
      else if (target) items.push({ label: openWord(target), onSelect: () => go(target) });
      if (services.copy) {
        if (row.target) {
          const c = copyOf(row.target);
          items.push({ label: c.label, onSelect: () => void copy(c.text, c.what) });
        }
        items.push({ label: "Copy line", onSelect: () => void copy(row.text, "the line") });
      }
      return items;
    };
    const showMenu = (row: StreamRow, x: number, y: number, back: HTMLElement | null) => {
      if (menuOf(row).length > 0) setMenu({ x, y, row, back });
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
    const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number, line: Line) => {
      const button = buttons.current[i] ?? null;
      if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
        e.preventDefault();
        if (!button) return;
        const r = button.getBoundingClientRect();
        showMenu(line.row, r.left, r.bottom, button);
        return;
      }
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (line.row.folded && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
        e.preventDefault();
        toggle(line.row.key, e.key === "ArrowRight");
        return;
      }
      const to: Record<string, number> = {
        ArrowDown: Math.min(lines.length - 1, i + 1),
        ArrowUp: Math.max(0, i - 1),
        Home: 0,
        End: lines.length - 1,
      };
      const next = to[e.key];
      if (next === undefined) return;
      e.preventDefault();
      setCurrent(next);
      buttons.current[next]?.focus();
    };

    const rowButton = (line: Line, i: number) => {
      const { row } = line;
      const time = rowTime(row, nowMs);
      const target = opens(row);
      const what = row.folded
        ? open.has(row.key)
          ? "Hide the changes"
          : "Show the changes"
        : target
          ? openWord(target)
          : null;
      return (
        <button
          type="button"
          ref={(b) => {
            buttons.current[i] = b;
          }}
          className={`activity__row activity__row--${row.source}${line.member ? " activity__row--member" : ""}`}
          tabIndex={i === at ? 0 : -1}
          aria-expanded={row.folded ? open.has(row.key) : undefined}
          aria-disabled={what === null ? true : undefined}
          title={`${time.title}${what ? `\n${what}` : ""}`}
          onFocus={() => setCurrent(i)}
          onKeyDown={(e) => onKeyDown(e, i, line)}
          onContextMenu={(e) => {
            e.preventDefault();
            const keyboard = e.clientX === 0 && e.clientY === 0;
            const r = e.currentTarget.getBoundingClientRect();
            showMenu(
              row,
              keyboard ? r.left : e.clientX,
              keyboard ? r.bottom : e.clientY,
              e.currentTarget,
            );
          }}
          {...selectableRow(() => activate(row))}
        >
          <span className="activity__text">
            {row.folded && (
              <span className="activity__fold" aria-hidden="true">
                {open.has(row.key) ? "▾ " : "▸ "}
              </span>
            )}
            {row.ref !== null && (
              <>
                <span className="git__hash">{row.ref}</span>{" "}
              </>
            )}
            {row.text}
          </span>{" "}
          <span className="activity__meta">
            {shown === "all" && !line.member && (
              <>
                <span className="activity__source">{SOURCE_LABELS[row.source]}</span>
                {" · "}
              </>
            )}
            <span className="activity__time">{time.text}</span>
          </span>
        </button>
      );
    };

    let index = 0;
    return (
      <div className="activity">
        <SegmentedChoice
          label="Show"
          options={(["all", ...SOURCES] as Shown[]).map((s) => ({
            value: s,
            label: s === "all" ? "All" : SOURCE_LABELS[s],
            count: count(s),
          }))}
          shown={shown}
          choose={(s) => choice.set(projectId, s)}
        />
        {note !== null && <p className="widget__note">{note}</p>}
        {start !== null && (
          <p className="widget__note">
            Since {timeText(start, false, new Date(nowMs))}: the last{" "}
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
          <p className="widget__note widget__note--error" role="status">
            {data.skipped === 1
              ? "1 stored activity line could not be read and is skipped."
              : `${data.skipped} stored activity lines could not be read and are skipped.`}
          </p>
        )}
        {rows.length === 0 ? (
          <p className="widget__note">
            {shown === "all" ? "No activity yet." : `No ${SOURCE_LABELS[shown]} activity yet.`}
          </p>
        ) : (
          <div className="activity__stream" aria-label="Activity" role="group">
            {days.map((day) => {
              const headingId = `activity-${projectId}-${day.day}`;
              return (
                <section key={day.day} className="activity__day" aria-labelledby={headingId}>
                  <h4 id={headingId} className="activity__heading" title={day.day}>
                    {dayHeading(day.ts, new Date(nowMs))}
                  </h4>
                  <ul className="activity__list" aria-labelledby={headingId}>
                    {day.rows.map((row) => {
                      const i = index++;
                      const members =
                        row.folded && open.has(row.key)
                          ? row.folded.map((m) => ({ row: m, member: true, i: index++ }))
                          : [];
                      return (
                        <li key={row.key} className="activity__item">
                          {rowButton({ row, member: false }, i)}
                          {members.length > 0 && (
                            <ul className="activity__members" aria-label="The changes">
                              {members.map((m) => (
                                <li key={m.row.key}>{rowButton(m, m.i)}</li>
                              ))}
                            </ul>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
            {hidden > 0 && (
              <p className="widget__note">
                {hidden === 1 ? "1 older row is not shown." : `${hidden} older rows are not shown.`}{" "}
                The newest {MAX_ROWS} are.
              </p>
            )}
          </div>
        )}
        {menu && (
          <ContextMenu
            x={menu.x}
            y={menu.y}
            heading={menu.row.text}
            label={`Actions for ${menu.row.text}`}
            items={menuOf(menu.row)}
            onClose={closeMenu}
          />
        )}
      </div>
    );
  }

  return defineWidget<ActivityView>({
    id: "activity",
    title: "Activity",
    source,
    emptyText: "",
    Body: ActivityBody,
  });
}
