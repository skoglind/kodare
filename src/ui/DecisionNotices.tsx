// The decision notices in Kodare's notice area (T-M7-05, D-161 (b), D-165): one per new pending decision, with the
// auto-mode countdown and Pause when Claude Code is about to answer it. Same look as the other notices; a blocking
// decision says so and has the danger edge. Any pointer, key or focus on a notice pauses its countdown (D-165).
// Decision titles and project names are untrusted: text nodes only, hidden characters made visible.
import { useStore } from "zustand";
import type { DecisionNotice, DecisionNoticesStore } from "../state/decisionNotices";
import { visible } from "../widgets/git/visible";
import { DialogButton } from "./common/DialogCard";

export function DecisionNotices({
  notices,
  activeId,
  projectName,
}: {
  notices: DecisionNoticesStore;
  activeId: string | null;
  projectName(projectId: string): string | null;
}) {
  const items = useStore(notices, (s) => s.items);
  const { interact, open, dismiss } = notices.getState();
  return (
    <>
      {items.map((n) => (
        <DecisionNoticeCard
          key={n.key}
          notice={n}
          project={n.projectId === activeId ? null : projectName(n.projectId)}
          onInteract={() => interact(n.key)}
          onOpen={() => open(n.key)}
          onDismiss={() => dismiss(n.key)}
        />
      ))}
    </>
  );
}

function DecisionNoticeCard({
  notice: n,
  project,
  onInteract,
  onOpen,
  onDismiss,
}: {
  notice: DecisionNotice;
  /** The project's name when it is not the active one. */
  project: string | null;
  onInteract(): void;
  onOpen(): void;
  onDismiss(): void;
}) {
  const running = n.auto?.kind === "running";
  const where = project !== null ? ` in ${visible(project)}` : "";
  return (
    <div
      className={`notice notice--decision${n.blocking ? " notice--blocking" : ""}`}
      role="group"
      aria-label={`${n.decisionId}${where}`}
      data-decision-notice={n.decisionId}
      onPointerDown={onInteract}
      onKeyDown={onInteract}
      onFocus={onInteract}
    >
      <div className="notice__text">
        <p className="notice__line">
          {n.blocking ? (
            <>
              <strong>Blocking:</strong> {n.decisionId}
              {where} needs your decision before Claude Code can go on
            </>
          ) : (
            <>
              {n.decisionId}
              {where} needs your decision
            </>
          )}
        </p>
        {n.title && <p className="notice__title">{visible(n.title)}</p>}
        <AutoLine notice={n} />
        <div className="notice__actions">
          {running && (
            <DialogButton kind="accent" onClick={onInteract}>
              Pause
            </DialogButton>
          )}
          <DialogButton kind={running ? "neutral" : "accent"} onClick={onOpen}>
            Open
          </DialogButton>
        </div>
      </div>
      <button
        type="button"
        className="notice__dismiss"
        aria-label={`Dismiss the notice about ${n.decisionId}`}
        onClick={onDismiss}
      >
        ×
      </button>
    </div>
  );
}

function AutoLine({ notice: n }: { notice: DecisionNotice }) {
  switch (n.auto?.kind) {
    case "running":
      return (
        <p className="notice__auto notice__auto--running" role="timer" aria-live="off">
          Claude Code will answer {n.decisionId} in{" "}
          <span className="notice__seconds">{n.auto.secondsLeft} s</span>
        </p>
      );
    case "answering":
      return <p className="notice__auto">Saving Claude Code&apos;s proposal as the answer…</p>;
    case "paused":
      return (
        <p className="notice__auto">
          Paused — Claude Code will not answer it; its proposal stays a suggestion.
        </p>
      );
    case "stopped":
      return (
        <p className="notice__auto">
          Not answered automatically: {visible(n.auto.message)}. Its proposal stays a suggestion.
        </p>
      );
    default:
      return null;
  }
}
