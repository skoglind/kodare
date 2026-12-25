// An Enter in Claude Code's question is its "Yes": nothing here may send one, or a focus, to the
// terminal by accident.
import { useSyncExternalStore, type MouseEvent } from "react";
import { useStore } from "zustand";
import { shortName, useAgent } from "../state/agents";
import { asksNow, type ClaudeWaitingStore } from "../state/claudeWaiting";
import { shortcutLabel } from "../state/shortcuts";
import { visible } from "../text/visible";
import { Button } from "./common/Button";
import { terminalSection } from "./focusReturn";
import { useReleasedEnter } from "./releasedEnter";

const FOCUS_EVENTS = ["focusin", "focusout", "focus", "blur"] as const;

function onFocusMoved(changed: () => void): () => void {
  // Later: between a focusout and its focusin nothing has the focus.
  const later = () => setTimeout(changed, 0);
  for (const e of FOCUS_EVENTS) window.addEventListener(e, later);
  return () => {
    for (const e of FOCUS_EVENTS) window.removeEventListener(e, later);
  };
}

const atClaude = (projectId: string): boolean =>
  document.hasFocus() &&
  (terminalSection(projectId, "claude")?.contains(document.activeElement) ?? false);

export function AskingNotice({
  waiting,
  project,
  onShow,
}: {
  waiting: ClaudeWaitingStore;
  project: { id: string; name: string } | null;
  onShow(projectId: string): void;
}) {
  const asks = useStore(waiting, (s) => project !== null && asksNow(s, project.id));
  const there = useSyncExternalStore(onFocusMoved, () => project !== null && atClaude(project.id));
  const agent = useAgent(project?.id ?? null);
  const enter = useReleasedEnter(() => project && onShow(project.id));
  if (!project || !asks || there) return null;
  // A press leaves the focus where the user types.
  const keepFocus = (e: MouseEvent) => e.preventDefault();
  return (
    <div className="notice notice--asking" data-asking-notice={project.id} data-keeps-focus="">
      <span className="notice__icon" aria-hidden="true">
        ?
      </span>
      <span className="notice__text">
        {shortName(agent)} is asking in {visible(project.name)}
      </span>
      <Button
        kind="primary"
        title={shortcutLabel("focusClaude") || undefined}
        onMouseDown={keepFocus}
        {...enter}
        onClick={() => onShow(project.id)}
      >
        Show in the terminal
      </Button>
      <Button
        kind="icon"
        className="notice__dismiss"
        aria-label="Dismiss until the next question"
        onMouseDown={keepFocus}
        onClick={() => waiting.getState().close(project.id)}
      >
        ×
      </Button>
    </div>
  );
}
