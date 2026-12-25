// Decision titles and project names are untrusted: text nodes only, hidden characters made visible.
import type { ReactNode } from "react";
import { useStore } from "zustand";
import { shownNotices, type DecisionNotice, type DecisionNoticesStore } from "./notices";
import { visible } from "../../text/visible";
import { Button } from "../../ui/common/Button";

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
  const { open, dismiss, openRest, dismissRest } = notices.getState();
  const { cards, rest } = shownNotices(items);
  return (
    <>
      {cards.map((n) => (
        <DecisionNoticeCard
          key={n.key}
          notice={n}
          project={n.projectId === activeId ? null : projectName(n.projectId)}
          onOpen={() => open(n.key)}
          onDismiss={() => dismiss(n.key)}
        />
      ))}
      {rest.length > 0 && (
        <NoticeCard
          name={`${rest.length} more decisions`}
          blocking={rest.some((n) => n.blocking)}
          action="Show them"
          onAct={openRest}
          onDismiss={dismissRest}
        >
          <p className="notice__title">{rest.length} more decisions are open</p>
        </NoticeCard>
      )}
    </>
  );
}

function DecisionNoticeCard({
  notice: n,
  project,
  onOpen,
  onDismiss,
}: {
  notice: DecisionNotice;
  /** The project's name when it is not the active one. */
  project: string | null;
  onOpen(): void;
  onDismiss(): void;
}) {
  const where = project !== null ? ` in ${visible(project)}` : "";
  return (
    <NoticeCard
      name={`${n.decisionId}${where}`}
      id={n.decisionId}
      blocking={n.blocking}
      action="Open"
      onAct={onOpen}
      onDismiss={onDismiss}
    >
      {n.title && <p className="notice__title">{visible(n.title)}</p>}
      <p className="notice__line">
        {n.blocking && <strong>Blocking: </strong>}
        {n.decisionId}
        {where} is open
      </p>
    </NoticeCard>
  );
}

function NoticeCard({
  name,
  id,
  blocking,
  action,
  onAct,
  onDismiss,
  children,
}: {
  name: string;
  /** Of the one decision it is about. */
  id?: string;
  blocking: boolean;
  action: string;
  onAct(): void;
  onDismiss(): void;
  children: ReactNode;
}) {
  return (
    // The name is on a plain box around the row: see the rows in controls.css.
    <div role="group" aria-label={name} data-decision-notice={id}>
      <div className={`notice notice--decision${blocking ? " notice--blocking" : ""}`}>
        <div className="notice__text">
          {children}
          <div className="notice__actions">
            <Button kind="primary" onClick={onAct}>
              {action}
            </Button>
          </div>
        </div>
        <Button
          kind="icon"
          className="notice__dismiss"
          aria-label={`Dismiss the notice about ${id ?? name}`}
          onClick={onDismiss}
        >
          ×
        </Button>
      </div>
    </div>
  );
}
