// Auto mode's level where the decisions are (T-INV-48, WB-24): "Auto: Off" or "Auto: Normal · 10 s" in the Decisions
// widget's footer and the Decision Inbox window's header — auto mode was visible only in Settings. A button that opens
// Settings › Project › Decisions (where the level is changed, and only there: D-165) when the host can; quiet while
// Off, in the accent colour while Claude Code may answer.
import { useEffect } from "react";
import { useStore } from "zustand";
import type { DecisionAutoLevel } from "../../ipc/types";
import type { DecisionAutoStore } from "../../state/decisionAuto";
import type { SettingsLink } from "../registry";

/** Settings › Project › Decisions, where auto mode is set. */
export const DECISION_SETTINGS: SettingsLink = {
  label: "Open decision settings",
  tab: "project",
  section: "settings-widget-decisions",
};

const LEVEL_TEXT: Record<DecisionAutoLevel, string> = {
  off: "Off",
  normal: "Normal",
  all_except_locked: "All except locked",
};

const LEVEL_HINT: Record<DecisionAutoLevel, string> = {
  off: "Only you answer decisions.",
  normal:
    "Claude Code may answer non-blocking decisions after a countdown; blocking ones wait for you.",
  all_except_locked:
    "Claude Code may answer every decision except those marked “Only you can answer”, after a countdown.",
};

/** "Auto: Normal · 10 s", "Auto: Off". (The chip shows nothing while the setting is not known.) */
export function autoText(level: DecisionAutoLevel, seconds: number): string {
  return level === "off" ? "Auto: Off" : `Auto: ${LEVEL_TEXT[level]} · ${seconds} s`;
}

export function AutoChip({
  projectId,
  auto,
  onOpen,
}: {
  projectId: string;
  auto: DecisionAutoStore;
  /** Opens the setting; `keyboard`: activated from the keyboard (the focus goes along). Without it a plain label. */
  onOpen?(keyboard: boolean): void;
}) {
  const entry = useStore(auto, (s) => s.byProject[projectId]);
  useEffect(() => {
    if (!auto.getState().byProject[projectId]) auto.getState().reload(projectId);
  }, [auto, projectId]);
  if (entry?.kind !== "ready") return null;
  const { level, countdownSeconds } = entry.settings;
  const text = autoText(level, countdownSeconds);
  const tip = `Auto mode — ${LEVEL_HINT[level]} Changed in Settings › Project › Decisions.`;
  const className = `decisions-auto${level === "off" ? "" : " decisions-auto--on"}`;
  if (!onOpen)
    return (
      <span className={className} title={tip}>
        {text}
      </span>
    );
  return (
    <button
      type="button"
      className={className}
      title={tip}
      aria-label={`${text}. Open the auto mode setting`}
      // `detail` is 0 for Enter / Space (no pointer click).
      onClick={(e) => onOpen(e.detail === 0)}
    >
      {text}
    </button>
  );
}
