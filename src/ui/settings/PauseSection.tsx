import { useState } from "react";
import { Dropdown } from "../common/Dropdown";
import type { PauseAfter } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import { FieldInput, Row, Sub, type OnState, type SaveState, withState } from "./fields";
import { ErrorLine } from "../common/loadStates";

const KEY = "claude.pauseAfterMinutes";
const MIN = 1;
const MAX = 240;
const FIRST = 10;

const WHEN_IDLE = [
  { value: "off", label: "Do nothing" },
  { value: "number", label: "Save the worklog" },
] as const;

export function GlobalPause({
  value,
  save,
  onState,
}: {
  value: PauseAfter | undefined;
  save(value: PauseAfter): Promise<SaveState>;
  onState: OnState;
}) {
  const agent = useAgent(null).name;
  const [problem, setProblem] = useState<string | null>(null);
  // An older backend has none.
  if (value === undefined) return null;
  const put = (next: PauseAfter) => {
    setProblem(null);
    return withState(onState, KEY, () => save(next));
  };
  return (
    <Sub
      id="settings-pause"
      title="Save when idle"
      info={
        `${agent} is asked to save the worklog, with no commit and no push. ` +
        "The project's tab then shows that it is safe to close."
      }
      nested
    >
      <Row label="When idle" at={KEY}>
        <Dropdown
          label="When idle"
          value={value === "off" ? "off" : "number"}
          options={WHEN_IDLE}
          onChange={(v) => void put(v === "off" ? "off" : FIRST)}
        />
      </Row>
      {value !== "off" && (
        <Row label="After minutes">
          <FieldInput
            label="After minutes"
            kind="number"
            min={MIN}
            max={MAX}
            value={String(value)}
            onSave={(text) => {
              const n = text.trim() === "" ? NaN : Number(text);
              if (Number.isInteger(n) && n >= MIN && n <= MAX) return put(n);
              const message = `must be a whole number from ${MIN} to ${MAX}`;
              setProblem(message);
              return Promise.resolve({ kind: "failed", message });
            }}
          />
        </Row>
      )}
      {problem && <ErrorLine>Not changed: it {problem}.</ErrorLine>}
    </Sub>
  );
}
