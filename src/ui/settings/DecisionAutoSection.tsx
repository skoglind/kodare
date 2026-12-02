// Settings › Project › Decisions: auto mode (T-M7-04; decision protocol §7.1, D-165, D-166). How far Claude Code may
// answer the project's decisions itself — Off (the default), Normal (non-blocking decisions), All except locked — and
// the countdown before Kodare saves its proposal (3–120 s, 10 by default). Kept in Kodare's own config, keyed by the
// project's UUID and folder, so nothing in the project can raise it; changed only here.
import { useEffect, useId } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { DecisionAutoLevel } from "../../ipc/types";
import type { DecisionAutoStore } from "../../state/decisionAuto";
import { Field, Row } from "./GeneralSettings";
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

export const COUNTDOWN_MIN = 3;
export const COUNTDOWN_MAX = 120;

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
  useEffect(() => {
    if (!auto.getState().byProject[projectId]) auto.getState().reload(projectId);
  }, [auto, projectId]);
  if (!entry || entry.kind === "loading") return <p className="settings__note">…</p>;
  if (entry.kind === "error")
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not read auto mode: {entry.message}
      </p>
    );
  const { level, countdownSeconds } = entry.settings;
  const put = (next: DecisionAutoLevel, seconds: number) => {
    setStatus({ error: false, text: "Saving…" });
    auto
      .getState()
      .set(projectId, next, seconds)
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
          "Auto mode: Claude Code may propose an answer to a decision, and Kodare saves it after a countdown " +
          "unless you step in (click, type or Pause). Stored in Kodare's own settings on this machine — files in " +
          "the project cannot change it."
        }
      >
        <select
          aria-label="Claude Code may answer"
          aria-describedby={hintId}
          value={level}
          onChange={(e) => put(e.target.value as DecisionAutoLevel, countdownSeconds)}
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
      <Field
        label="Countdown (seconds)"
        hint={`${COUNTDOWN_MIN}–${COUNTDOWN_MAX}; how long you have to step in`}
        kind="number"
        min={COUNTDOWN_MIN}
        max={COUNTDOWN_MAX}
        value={String(countdownSeconds)}
        onSave={(v) => {
          const n = Number(v);
          if (v.trim() === "" || !Number.isInteger(n) || n < COUNTDOWN_MIN || n > COUNTDOWN_MAX)
            setStatus({
              error: true,
              text: `The countdown must be a whole number of seconds from ${COUNTDOWN_MIN} to ${COUNTDOWN_MAX}.`,
            });
          else put(level, n);
        }}
      />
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
