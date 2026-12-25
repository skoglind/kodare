// What the usage rules put in force per open project, as Rust decides and follows it (`usage_control.rs`, `followers.rs`):
// what is shown of it.
import type { StoreApi } from "zustand/vanilla";
import type { UsageChoices, UsageControlView } from "../../ipc/types";

export interface UsageControlState {
  byProject: Readonly<Record<string, UsageControlView>>;
}
export type UsageControlStore = StoreApi<UsageControlState>;

export interface UsageControl {
  store: UsageControlStore;
  /** Lets Claude Code go past the rules until the reset, or no longer. Rejects with the reason. */
  ignore(projectId: string, ignore: boolean): Promise<void>;
  /** The work does not go on by itself. */
  cancel(projectId: string): Promise<void>;
  /** "Continue": rejects with the reason when Claude Code cannot take the line. */
  resume(projectId: string): Promise<void>;
}

const QUOTA = { fiveHour: "5 h", sevenDay: "7 d" };

/** "5 h 70 %: agents on sonnet, medium". */
export function runsText({ main, agents }: { main: UsageChoices; agents: UsageChoices }): string[] {
  const lines = new Map<string, string[]>();
  for (const [who, c] of [
    ["agents", agents],
    ["main", main],
  ] as const) {
    for (const choice of [c.model, c.effort]) {
      if (!choice) continue;
      const line = `${QUOTA[choice.quota]} ${choice.from} %: ${who} on`;
      lines.set(line, [...(lines.get(line) ?? []), choice.value]);
    }
  }
  return [...lines].map(([line, values]) => `${line} ${values.join(", ")}`);
}

/** Held work that Kodare starts again without the user. */
export const goesOnByItself = (view: UsageControlView | undefined): boolean =>
  view?.held?.action === "resume" && (view.held.until !== null || view.held.computer);
