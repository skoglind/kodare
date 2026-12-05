// Settings › Project › Decisions: auto mode (T-M7-04; decision protocol §7.1, D-165, D-166). How far Claude Code may
// answer the project's decisions itself — Off (the default), Normal (non-blocking decisions), All except locked. Kept in
// Kodare's own config, keyed by the project's UUID and folder, so nothing in the project can raise it; changed only
// here. The countdown before Kodare saves a proposal (3–120 s, 10 by default) is kept as it is: changed by hand in
// `decisions-auto.json` (`countdownSeconds`, DEC-000051).
import { useEffect, useId } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { DecisionAutoLevel } from "../../ipc/types";
import type { DecisionAutoStore } from "../../state/decisionAuto";
import { Row } from "./GeneralSettings";
import { useStatusNote } from "./statusNote";

const LEVELS: { level: DecisionAutoLevel; label: string; hint: string }[] = [
  { level: "off", label: "Off", hint: "Only you answer decisions (the default)." },
  {
    level: "normal",
    label: "Normal",
    hint: "Claude Code may answer non-blocking decisions; blocking ones wait for you.",
  },
  {
    level: "all_except_locked",
    label: "All except locked",
    hint: "Claude Code may answer every decision except those marked “Only you can answer”.",
  },
];

export function DecisionAutoSection({
  projectId,
  auto,
}: {
  projectId: string;
  auto: DecisionAutoStore;
}) {
  const entry = useStore(auto, (s) => s.byProject[projectId]);
  const [status, setStatus] = useStatusNote<{ error: boolean; text: string }>();
  const hintId = useId();
  // Read again each time the section shows: the countdown may have been changed in the file by hand (DEC-000051).
  useEffect(() => {
    auto.getState().reload(projectId);
  }, [auto, projectId]);
  if (!entry || entry.kind === "loading") return <p className="settings__note">…</p>;
  if (entry.kind === "error")
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not read auto mode: {entry.message}
      </p>
    );
  const { level, countdownSeconds } = entry.settings;
  const put = (next: DecisionAutoLevel) => {
    // DEC-000051: nothing while it saves; the toast says "Saved.", the line only a failure.
    setStatus(null);
    auto
      .getState()
      .set(projectId, next)
      .then(
        () => setStatus({ error: false, text: "Saved." }),
        (e: unknown) =>
          setStatus({ error: true, text: `Could not save auto mode: ${toIpcError(e).message}` }),
      );
  };
  const current = LEVELS.find((l) => l.level === level) ?? LEVELS[0]!;
  return (
    <div className="settings__project settings__decision-auto" aria-label="Decision auto mode">
      <Row
        label="Claude Code may answer"
        hint={current.hint}
        more={
          `Auto mode: Claude Code may propose an answer to a decision, and Kodare saves it after a ${countdownSeconds} s ` +
          "countdown unless you step in (click, type or Pause). Stored in Kodare's own settings on this machine " +
          "(decisions-auto.json, where countdownSeconds is changed by hand) — files in the project cannot change it."
        }
      >
        <select
          aria-label="Claude Code may answer"
          aria-describedby={hintId}
          value={level}
          onChange={(e) => put(e.target.value as DecisionAutoLevel)}
        >
          {LEVELS.map((l) => (
            <option key={l.level} value={l.level}>
              {l.label}
            </option>
          ))}
        </select>
        <span id={hintId} hidden>
          {current.hint}
        </span>
      </Row>
      {status && (
        <p
          className={`settings__status${status.error ? " settings__status--error" : ""}`}
          role={status.error ? "alert" : "status"}
        >
          {status.text}
        </p>
      )}
    </div>
  );
}
