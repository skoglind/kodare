import type { PauseAfter } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import { Dropdown, type DropdownOption } from "../common/Dropdown";
import { Row, Sub, type OnState, type SaveState, withState } from "./fields";

const KEY = "claude.keepGoingAfterMinutes";
const CHOICES: readonly PauseAfter[] = ["off", 2, 5, 10, 15, 30, 60];

export const keepGoingInfo = (agent: string): string =>
  `${agent} is asked to go on with its tasks when it has been quiet and you have not touched Kodare for that long. ` +
  "It is asked again only after real work, at most 10 times without you, and never when no task is left. " +
  "Kodare answers and approves nothing for you.";

export const keepGoingText = (after: PauseAfter): string =>
  after === "off" ? "Off" : `After ${after} min`;

/** With `now`, when a settings file says another number. */
export const keepGoingOptions = (now: PauseAfter | null): DropdownOption<string>[] =>
  [...CHOICES, ...(now === null || CHOICES.includes(now) ? [] : [now])].map((after) => ({
    value: String(after),
    label: keepGoingText(after),
  }));

export const keepGoingOf = (value: string): PauseAfter => (value === "off" ? value : Number(value));

export function GlobalKeepGoing({
  value,
  save,
  onState,
}: {
  value: PauseAfter | undefined;
  save(value: PauseAfter): Promise<SaveState>;
  onState: OnState;
}) {
  const agent = useAgent(null).name;
  if (value === undefined) return null;
  return (
    <Sub id="settings-keep-going" title="Keep going" info={keepGoingInfo(agent)} nested>
      <Row label="When you are away" at={KEY}>
        <Dropdown
          label="When you are away"
          value={String(value)}
          options={keepGoingOptions(value)}
          onChange={(v) => void withState(onState, KEY, () => save(keepGoingOf(v)))}
        />
      </Row>
    </Sub>
  );
}
