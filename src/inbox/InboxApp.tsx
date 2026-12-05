// The Decision Inbox window (T-M7-06; D-160 (a), D-164; AC-M7-09, -11, -12): one project's decisions — the list on
// the left (the history view's list in "Waiting first" order: open decisions first, blocking ones first and marked;
// its filter and search), the selected decision with its answer form on the right (DecisionView + AnswerForm, the same
// components as the Documents tab). A narrow window shows one of them at a time: the list, then the decision with
// "All decisions" to go back.
//
// The header names the project and switches among the main window's open projects (each with its waiting count);
// "Follow the active tab" makes the window follow the main window's project tab (the default), else it stays where
// it is. Its two window options (D-164), in the "Window" menu (T-INV-48): "Always on top" and "Open at start" (when
// it was open as Kodare closed).
//
// Keyboard (AC-M7-09): Up/Down/Home/End in the list, Enter opens (the focus goes to the decision's first open
// question), Tab into the questions, Esc back to the list (to the same row), Ctrl+W closes the window. Opening a
// decision from the list is the user stepping in: auto mode's countdown for it stops (D-165), as in the widget.
//
// T-M7-07: a project file named in a decision opens in the main window's Documents (this window reads no file);
// closing the window with an unsent answer asks first ("Discard and close" / "Keep editing", focused — the common
// order of Kodare's questions, UX-21).
//
// T-INV-48: saving a first answer moves on to the next waiting decision (blocking first) and says so in the notice
// line (WB-25); the header shows auto mode's level, which opens the setting in the main window (WB-24); "Always on
// top" and "Open at start" sit in a "Window" menu beside "Follow the active tab" (WB-29, D-196); blocking is amber
// (WB-28).
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import { detailKey, type DecisionsStore, type ProjectDecisions } from "../state/decisions";
import type { DecisionAutoStore } from "../state/decisionAuto";
import { DialogButton, DialogCard } from "../ui/common/DialogCard";
import { DecisionHistory } from "../ui/documents/decision/DecisionHistory";
import {
  DecisionView,
  unavailableText,
  type DecisionAnswering,
} from "../ui/documents/decision/DecisionView";
import { unsentDrafts } from "../ui/documents/decision/drafts";
import { sortEntries, visible, waitingAfter } from "../ui/documents/decision/render";
import { ContextMenu } from "../ui/ContextMenu";
import { AutoChip } from "../widgets/decisions/AutoChip";
import { returnToWidget } from "../widgets/decisions/focusReturn";
import { commandKey } from "../ui/platform";
import { currentProject, type InboxStore } from "./inboxState";

/** Below this width (CSS px) the window shows the list or one decision, not both. */
export const NARROW = 760;

export interface InboxAppProps {
  inbox: InboxStore;
  decisions: DecisionsStore;
  answering: DecisionAnswering;
  auto?: DecisionAutoStore;
}

/** "3 waiting · 1 blocking" for a project's summary; "" when nothing is known yet. */
export function waitingText(p: ProjectDecisions | undefined): string {
  if (p?.kind !== "ready" || p.summary.unavailable) return "";
  const { pending, blocking } = p.summary.counts;
  if (pending === 0) return "nothing waiting";
  return blocking > 0 ? `${pending} waiting · ${blocking} blocking` : `${pending} waiting`;
}

function useNarrow(): boolean {
  const [narrow, setNarrow] = useState(() => window.innerWidth < NARROW);
  useEffect(() => {
    const on = () => setNarrow(window.innerWidth < NARROW);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return narrow;
}

export function InboxApp({ inbox, decisions, answering, auto }: InboxAppProps) {
  const link = useStore(inbox, (s) => s.link);
  const projects = useStore(inbox, (s) => s.projects);
  const project = useStore(inbox, currentProject);
  const pinned = useStore(inbox, (s) => s.pinned);
  const active = useStore(inbox, (s) => s.active);
  const selectedMap = useStore(inbox, (s) => s.selected);
  const alwaysOnTop = useStore(inbox, (s) => s.alwaysOnTop);
  const reopenAtStart = useStore(inbox, (s) => s.reopenAtStart);
  const optionsError = useStore(inbox, (s) => s.optionsError);
  const fileError = useStore(inbox, (s) => s.fileError);
  const closeAsked = useStore(inbox, (s) => s.closeAsked);
  const byProject = useStore(decisions, (s) => s.byProject);
  const narrow = useNarrow();
  const [detailShown, setDetailShown] = useState(false);
  /** The notice line: an info (a saved answer, moved on) or a warning (a link's failure). */
  const [notice, setNotice] = useState<{ text: string; level: "info" | "warning" } | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const closingByPress = useRef(false);
  const switcherId = useId();

  const projectId = project?.id ?? null;
  const summary = projectId !== null ? byProject[projectId] : undefined;
  const ready = summary?.kind === "ready" && !summary.summary.unavailable ? summary.summary : null;
  const selected = projectId !== null ? (selectedMap[projectId] ?? null) : null;
  const firstWaiting = useMemo(() => {
    const first = ready ? sortEntries(ready.entries, "waiting")[0] : undefined;
    return first?.status === "pending" ? first.id : null;
  }, [ready]);

  // A wide window opens on the first decision waiting for you (blocking first) when none is selected; it does not
  // count as stepping in (the countdown keeps running until the user acts).
  useEffect(() => {
    if (!narrow && projectId !== null && selected === null && firstWaiting !== null)
      inbox.getState().select(firstWaiting);
  }, [narrow, projectId, selected, firstWaiting, inbox]);

  // A pause made in the main window is read back when this window gets the focus (pauses are kept by the backend).
  useEffect(() => {
    if (!auto || projectId === null) return;
    const on = () => auto.getState().reload(projectId);
    window.addEventListener("focus", on);
    return () => window.removeEventListener("focus", on);
  }, [auto, projectId]);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  // A new project: back to its list in a narrow window.
  useEffect(() => setDetailShown(false), [projectId]);

  // A first answer saved here: on to the next waiting decision (blocking first), said in the notice line (WB-25). A
  // correction stays (its view offers "Next waiting decision").
  useEffect(
    () =>
      answering.drafts.subscribe((s, prev) => {
        const st = inbox.getState();
        const pid = st.current;
        const sel = pid !== null ? st.selected[pid] : undefined;
        if (pid === null || sel === undefined) return;
        const key = detailKey(pid, sel);
        const d = s.drafts[key];
        if (d?.phase !== "saved" || prev.drafts[key]?.phase === "saved" || d.mode !== "answer")
          return;
        const p = decisions.getState().byProject[pid];
        const waiting = waitingAfter(p?.kind === "ready" ? p.summary.entries : [], sel);
        const next = waiting[0];
        if (next) {
          st.select(next.id);
          setNotice({
            level: "info",
            text: `Answer to ${sel} saved. Showing the next waiting decision, ${next.id} (${waiting.length} left).`,
          });
        } else
          setNotice({
            level: "info",
            text: `Answer to ${sel} saved. Nothing else is waiting for you.`,
          });
      }),
    [answering.drafts, decisions, inbox],
  );

  const open = (decisionId: string) => {
    // Opening it is the user stepping in: a running countdown stops for good (D-165).
    if (projectId !== null) auto?.getState().pause(projectId, decisionId);
    inbox.getState().select(decisionId);
    setDetailShown(true);
  };

  // Back to the list in a narrow window: the focus goes to the decision's row once the list is shown again.
  const focusRow = useRef<string | null>(null);
  const backToList = () => {
    focusRow.current = selected;
    setDetailShown(false);
  };
  const showList = !narrow || !detailShown || selected === null;
  useEffect(() => {
    const id = focusRow.current;
    if (!showList || id === null || projectId === null) return;
    focusRow.current = null;
    returnToWidget(projectId, id);
  }, [showList, projectId]);

  // Ctrl+W closes the window wherever the focus is (also on the page itself, after a dialog went; F-M7-02).
  useEffect(() => {
    const on = (e: globalThis.KeyboardEvent) => {
      // Cmd+W on macOS (TASK-000122).
      if (commandKey(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "w") {
        e.preventDefault();
        inbox.getState().close();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [inbox]);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The decision view's own Esc (its dialogs, the row in a wide window) comes first.
    if (e.key === "Escape" && !e.defaultPrevented && narrow && detailShown) {
      e.preventDefault();
      backToList();
    }
  };

  const showDetail = !narrow || (detailShown && selected !== null);

  let body;
  if (link.kind === "failed")
    body = (
      <div className="inbox__empty" role="alert">
        <p>This window lost its connection to Kodare ({visible(link.message)}).</p>
        <p>Close it and open it again from the Decisions widget.</p>
      </div>
    );
  else if (link.kind === "connecting")
    body = (
      <div className="inbox__empty" role="status">
        <p>Connecting to Kodare…</p>
      </div>
    );
  else if (project === null)
    body = (
      <div className="inbox__empty" role="status">
        <p className="inbox__empty-title">No project open</p>
        <p>Open a project in Kodare&apos;s main window; this window then shows its decisions.</p>
      </div>
    );
  else
    body = (
      <div className={`inbox__panes${narrow ? " inbox__panes--narrow" : ""}`}>
        {showList && (
          <section className="inbox__list" aria-label={`Decisions in ${visible(project.name)}`}>
            <DecisionHistory
              key={project.id}
              projectId={project.id}
              decisions={decisions}
              openDecision={open}
              selectedId={selected}
              initialSort="waiting"
              rowFocus
            />
          </section>
        )}
        {showDetail && (
          <section className="inbox__detail" aria-label="Selected decision">
            {narrow && (
              <div className="inbox__back">
                <button type="button" onClick={backToList} title="Back to the list (Esc)">
                  ← All decisions
                </button>
              </div>
            )}
            {selected !== null ? (
              <DecisionView
                key={`${project.id}\n${selected}`}
                projectId={project.id}
                decisionId={selected}
                decisions={decisions}
                answering={answering}
                links={{
                  openDecision: (id) => open(id),
                  openFile: (path, line) => void inbox.getState().openFile(project.id, path, line),
                  notify: (text) => setNotice({ text, level: "warning" }),
                }}
              />
            ) : (
              <NoSelection name={project.name} summary={summary} />
            )}
          </section>
        )}
      </div>
    );

  return (
    <div className="inbox" onKeyDown={onKeyDown}>
      <header className="inbox__bar">
        <div className="inbox__where">
          <h1 className="inbox__title">Decisions</h1>
          {projects.length > 0 && (
            <>
              <label className="inbox__label" htmlFor={switcherId}>
                Project
              </label>
              <select
                id={switcherId}
                className="inbox__select"
                value={projectId ?? ""}
                onChange={(e) => inbox.getState().choose(e.target.value)}
                title="The open projects in Kodare"
              >
                {projects.map((p) => {
                  const waiting = waitingText(byProject[p.id]);
                  return (
                    <option key={p.id} value={p.id}>
                      {visible(p.name)}
                      {p.id === active ? " (active tab)" : ""}
                      {waiting ? ` — ${waiting}` : ""}
                    </option>
                  );
                })}
              </select>
              {project && (
                <span
                  className={`inbox__waiting${ready && ready.counts.blocking > 0 ? " inbox__waiting--blocking" : ""}`}
                  role="status"
                >
                  {waitingText(summary)}
                </span>
              )}
              {project && auto && (
                <AutoChip
                  projectId={project.id}
                  auto={auto}
                  onOpen={
                    inbox.getState().canOpenSettings
                      ? () => void inbox.getState().openSettings(project.id)
                      : undefined
                  }
                />
              )}
            </>
          )}
        </div>
        <div className="inbox__options" role="group" aria-label="Window options">
          <label
            className="inbox__option"
            title="Show the project of Kodare's active project tab, and switch when the tab changes"
          >
            <input
              type="checkbox"
              checked={!pinned}
              onChange={(e) => inbox.getState().setPinned(!e.target.checked)}
            />
            Follow the active tab
          </label>
          <button
            ref={menuButton}
            type="button"
            className="inbox__menu-button"
            aria-haspopup="menu"
            aria-expanded={menuAt !== null}
            title="Always on top, Open at start"
            // A press while the menu is open closes it (the menu's own outside-press does): the click must not
            // open it again.
            onMouseDown={() => {
              closingByPress.current = menuAt !== null;
            }}
            onClick={(e) => {
              if (closingByPress.current) {
                closingByPress.current = false;
                return;
              }
              const r = e.currentTarget.getBoundingClientRect();
              setMenuAt((m) => (m ? null : { x: r.left, y: r.bottom }));
            }}
          >
            Window ▾
          </button>
        </div>
      </header>
      {menuAt && (
        <ContextMenu
          x={menuAt.x}
          y={menuAt.y}
          label="Window options"
          items={[
            {
              label: "Always on top",
              checked: alwaysOnTop,
              onSelect: () => void inbox.getState().setOptions({ alwaysOnTop: !alwaysOnTop }),
            },
            {
              label: "Open at start",
              checked: reopenAtStart,
              onSelect: () => void inbox.getState().setOptions({ reopenAtStart: !reopenAtStart }),
            },
          ]}
          onClose={() => {
            setMenuAt(null);
            // Back to the button when the menu took the focus along (T-UX-01).
            setTimeout(() => {
              const at = document.activeElement;
              if (!at || at === document.body) menuButton.current?.focus();
            }, 0);
          }}
        />
      )}
      {(optionsError !== null || fileError !== null) && (
        <p className="inbox__notice selectable" role="alert">
          {optionsError !== null
            ? `Could not change the window option: ${visible(optionsError)}`
            : visible(fileError ?? "")}
        </p>
      )}
      {optionsError === null && fileError === null && notice !== null && (
        <p
          className={`inbox__notice inbox__notice--${notice.level} selectable`}
          role={notice.level === "info" ? "status" : "alert"}
        >
          {visible(notice.text)}
        </p>
      )}
      <main className="inbox__body selectable">{body}</main>
      {closeAsked && <CloseQuestion inbox={inbox} answering={answering} />}
    </div>
  );
}

/** Closing the window with unsent answers (T-M7-07): they are named; "Discard and close" (the primary, red) or "Keep
 * editing" (the safe one, focused) — the common order of Kodare's questions (UX-21, DialogCard.tsx). */
function CloseQuestion({ inbox, answering }: { inbox: InboxStore; answering: DecisionAnswering }) {
  const drafts = useStore(answering.drafts, (s) => s.drafts);
  const projects = useStore(inbox, (s) => s.projects);
  const unsent = unsentDrafts(drafts);
  const nameOf = (id: string) => visible(projects.find((p) => p.id === id)?.name ?? "");
  const several = projects.length > 1;
  return (
    <DialogCard
      modal
      tone="warning"
      title={
        unsent.length === 1
          ? "Close without saving your answer?"
          : "Close without saving your answers?"
      }
      onEscape={() => inbox.getState().keepOpen()}
      className="inbox__close-question"
      actions={
        <>
          <DialogButton
            kind="danger"
            onClick={() => {
              const store = answering.drafts.getState();
              for (const d of unsentDrafts(store.drafts)) store.discard(d.projectId, d.decisionId);
              void inbox.getState().closeDiscarding();
            }}
          >
            Discard and close
          </DialogButton>
          <DialogButton autoFocus onClick={() => inbox.getState().keepOpen()}>
            Keep editing
          </DialogButton>
        </>
      }
    >
      <p>
        Nothing of {unsent.length === 1 ? "this answer" : "these answers"} has been saved; the
        decisions stay open for Claude Code.
      </p>
      <ul className="inbox__close-list">
        {unsent.map((d) => (
          <li key={`${d.projectId}\n${d.decisionId}`}>
            {d.mode === "correct" ? "Correction of " : "Answer to "}
            {d.decisionId}
            {several ? ` in ${nameOf(d.projectId)}` : ""}
          </li>
        ))}
      </ul>
    </DialogCard>
  );
}

function NoSelection({ name, summary }: { name: string; summary: ProjectDecisions | undefined }) {
  if (!summary || summary.kind === "loading")
    return (
      <div className="inbox__empty" role="status">
        <p>Loading the decisions of {visible(name)}…</p>
      </div>
    );
  if (summary.kind === "error")
    return (
      <div className="inbox__empty" role="status">
        <p className="inbox__empty-title">Could not read the decisions of {visible(name)}</p>
        <p>{visible(summary.message)}</p>
      </div>
    );
  if (summary.summary.unavailable)
    return (
      <div className="inbox__empty" role="status">
        <p className="inbox__empty-title">No decisions in {visible(name)} yet</p>
        <p>{unavailableText(summary.summary.unavailable)}</p>
        <p>Set it up in Kodare&apos;s main window: Settings › Project › AI workspace.</p>
      </div>
    );
  const ready = summary.summary;
  return (
    <div className="inbox__empty" role="status">
      {ready.counts.pending > 0 ? (
        <>
          <p className="inbox__empty-title">Choose a decision</p>
          <p>
            {ready.counts.pending} {ready.counts.pending === 1 ? "decision is" : "decisions are"}{" "}
            waiting for you in {visible(name)}. Pick one in the list (↑ ↓ and Enter).
          </p>
        </>
      ) : (
        <>
          <p className="inbox__empty-title">No open decisions in {visible(name)}</p>
          <p>
            When Claude Code needs your answer, it asks here.
            {ready.entries.length > 0 && " Earlier decisions are in the list."}
          </p>
        </>
      )}
    </div>
  );
}
