// The same view and form as the Documents tab. This window reads no file: a project file named in a
// decision opens in the main window's Documents.
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import type { Elsewhere } from "../nextDecision";
import { Button } from "../../../ui/common/Button";
import {
  entryOf,
  summaryOf,
  validDecisionId,
  type DecisionsStore,
  type ProjectDecisions,
} from "../../../state/decisions";
import type { ItemLinks } from "../../../ui/common/ItemLink";
import { Announcer } from "../../../ui/announce";
import { ConfirmCard } from "../../../ui/common/DialogCard";
import { DecisionHistory } from "../DecisionHistory";
import { DecisionView, type DecisionAnswering } from "../DecisionView";
import { unsentDrafts } from "../drafts";
import { sortEntries, visible } from "../render";
import { returnToRow } from "../../../ui/rowFocus";
import { type InboxStore } from "./inboxState";
import { currentProject } from "../../../windows/secondaryWindow";
import {
  NothingToShow,
  ProjectSwitcher,
  useCloseKey,
  WindowHead,
  WindowMessage,
} from "../../../windows/WindowParts";
import { FolderUnavailable, LoadFailed, Loading } from "../../../ui/common/loadStates";

/** CSS px; below it the window shows the list or one decision, not both. */
const NARROW = 760;

interface InboxAppProps {
  inbox: InboxStore;
  decisions: DecisionsStore;
  answering: DecisionAnswering;
  copy(text: string): Promise<void>;
}

/** "3 open · 1 blocking"; "" when nothing is known yet. */
function openText(p: ProjectDecisions | undefined): string {
  if (p?.kind !== "ready" || p.summary.unavailable) return "";
  const { pending, blocking } = p.summary.counts;
  if (pending === 0) return "none open";
  return blocking > 0 ? `${pending} open · ${blocking} blocking` : `${pending} open`;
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

export function InboxApp({ inbox, decisions, answering, copy }: InboxAppProps) {
  const link = useStore(inbox, (s) => s.link);
  const projects = useStore(inbox, (s) => s.projects);
  const project = useStore(inbox, currentProject);
  const pinned = useStore(inbox, (s) => s.pinned);
  const active = useStore(inbox, (s) => s.active);
  const selectedMap = useStore(inbox, (s) => s.selected);
  const alwaysOnTop = useStore(inbox, (s) => s.alwaysOnTop);
  const closeAsked = useStore(inbox, (s) => s.closeAsked);
  const byProject = useStore(decisions, (s) => s.byProject);
  const narrow = useNarrow();
  const [detailShown, setDetailShown] = useState(false);

  const projectId = project?.id ?? null;
  const summary = projectId !== null ? byProject[projectId] : undefined;
  const ready = summary?.kind === "ready" && !summary.summary.unavailable ? summary.summary : null;
  const selected = projectId !== null ? (selectedMap[projectId] ?? null) : null;
  const firstWaiting = useMemo(() => {
    const first = ready ? sortEntries(ready.entries, "waiting")[0] : undefined;
    return first?.status === "pending" ? first.id : null;
  }, [ready]);

  // Blocking first, when none is selected.
  useEffect(() => {
    if (!narrow && projectId !== null && selected === null && firstWaiting !== null)
      inbox.getState().select(firstWaiting);
  }, [narrow, projectId, selected, firstWaiting, inbox]);

  // A new project: back to its list in a narrow window, unless a decision there was asked for.
  const toDecision = useRef(false);
  useEffect(() => {
    if (!toDecision.current) setDetailShown(false);
    toDecision.current = false;
  }, [projectId]);

  const open = useCallback(
    (decisionId: string) => {
      inbox.getState().select(decisionId);
      setDetailShown(true);
    },
    [inbox],
  );
  const elsewhere = useMemo<Elsewhere>(
    () => ({
      projects: () => inbox.getState().projects,
      open: (id, decisionId) => {
        toDecision.current = true;
        inbox.getState().choose(id);
        open(decisionId);
      },
    }),
    [inbox, open],
  );
  // This window shows decisions only: a task or a commit stays text.
  const items = useMemo<ItemLinks | undefined>(() => {
    if (projectId === null) return undefined;
    const state = () => decisions.getState();
    return {
      can: (name) =>
        validDecisionId(name) &&
        (entryOf(state(), projectId, name) !== null ||
          (summaryOf(state(), projectId)?.counts.archived ?? 0) > 0),
      title: (name) => entryOf(state(), projectId, name)?.title ?? null,
      open,
      subscribe: (changed) => decisions.subscribe(changed),
    };
  }, [decisions, open, projectId]);

  // The focus goes to the decision's row once the list is shown again.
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
    returnToRow("decision", projectId, id);
  }, [showList, projectId]);

  useCloseKey(inbox);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The decision view's own Esc (its dialogs, the row in a wide window) comes first.
    if (e.key === "Escape" && !e.defaultPrevented && narrow && detailShown) {
      e.preventDefault();
      backToList();
    }
  };

  const showDetail = !narrow || (detailShown && selected !== null);

  const retry = () => {
    if (projectId !== null) decisions.getState().refresh(projectId);
  };
  let body;
  if (link.kind !== "live" || project === null)
    body = <NothingToShow link={link} className="inbox__empty" />;
  // Said once, in place of both panes.
  else if (summary?.kind === "ready" && summary.summary.unavailable)
    body = <NoSelection summary={summary} retry={retry} />;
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
              countBlocking={false}
              menu={{ copy, notify: inbox.getState().notify }}
            />
          </section>
        )}
        {showDetail && (
          <section className="inbox__detail" aria-label="Selected decision">
            {narrow && (
              <div className="inbox__back">
                <Button onClick={backToList} title="Back to the list (Esc)">
                  ← All decisions
                </Button>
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
                  items,
                  openDecision: open,
                  elsewhere,
                  openFile: (path, line) => void inbox.getState().openFile(project.id, path, line),
                  notify: inbox.getState().notify,
                  copy,
                }}
              />
            ) : (
              <NoSelection summary={summary} retry={retry} />
            )}
          </section>
        )}
      </div>
    );

  return (
    <div className="inbox" onKeyDown={onKeyDown}>
      <WindowHead
        title="Decision Inbox"
        follow={{ on: !pinned, set: (on) => inbox.getState().setPinned(!on) }}
        alwaysOnTop={{ on: alwaysOnTop, set: (on) => inbox.getState().setAlwaysOnTop(on) }}
        refresh={projectId === null ? undefined : retry}
      >
        <ProjectSwitcher
          projects={projects}
          active={active}
          current={projectId}
          choose={(id) => inbox.getState().choose(id)}
          summary={(id) => openText(byProject[id])}
          summaryClass={ready && ready.counts.blocking > 0 ? " inbox__waiting--blocking" : ""}
        />
      </WindowHead>
      <WindowMessage win={inbox} />
      <main className="inbox__body selectable">{body}</main>
      {closeAsked && <CloseQuestion inbox={inbox} answering={answering} />}
      <Announcer />
    </div>
  );
}

function CloseQuestion({ inbox, answering }: { inbox: InboxStore; answering: DecisionAnswering }) {
  const drafts = useStore(answering.drafts, (s) => s.drafts);
  const projects = useStore(inbox, (s) => s.projects);
  const unkept = useStore(inbox, (s) => s.unkept);
  const unsent = unsentDrafts(drafts).filter((d) => unkept.includes(d.projectId));
  const nameOf = (id: string) => visible(projects.find((p) => p.id === id)?.name ?? "");
  const several = projects.length > 1;
  return (
    <ConfirmCard
      modal
      tone="warning"
      title={
        unsent.length === 1
          ? "Close without saving your answer?"
          : "Close without saving your answers?"
      }
      className="inbox__close-question"
      confirm="Discard"
      onConfirm={() => {
        for (const d of unsent) answering.drafts.getState().discard(d.projectId, d.decisionId);
        inbox.getState().close();
      }}
      onCancel={() => inbox.getState().keepOpen()}
    >
      <ul className="inbox__close-list">
        {unsent.map((d) => (
          <li key={`${d.projectId}\n${d.decisionId}`}>
            {d.mode === "correct" ? "Correction of " : "Answer to "}
            {d.decisionId}
            {several ? ` in ${nameOf(d.projectId)}` : ""}
          </li>
        ))}
      </ul>
    </ConfirmCard>
  );
}

function NoSelection({ summary, retry }: { summary: ProjectDecisions | undefined; retry(): void }) {
  if (!summary || summary.kind === "loading")
    return (
      <div className="inbox__empty" role="status">
        <Loading />
      </div>
    );
  if (summary.kind === "error")
    return (
      <LoadFailed
        className="inbox__empty"
        what="the decisions"
        message={summary.message}
        retry={retry}
      />
    );
  if (summary.summary.unavailable)
    return (
      <FolderUnavailable
        folder="decisions"
        className="inbox__empty"
        why={summary.summary.unavailable}
        retry={retry}
      />
    );
  const ready = summary.summary;
  return (
    <div className="inbox__empty" role="status">
      <p className="inbox__empty-title">
        {ready.counts.pending > 0 ? "Choose a decision" : "No open decisions"}
      </p>
    </div>
  );
}
