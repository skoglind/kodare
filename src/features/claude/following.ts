// How each open project's Claude Code stands with what Rust does by itself for it (`src-tauri/src/followers.rs`): the
// usage rules, the idle pause, work that goes on, and what waits to be told. The page only shows it, and says what the
// user does.
import { createStore, type StoreApi } from "zustand/vanilla";
import type {
  FollowersEvent,
  Given,
  KeepGoing,
  Shown,
  UntoldId,
  UsageControlView,
} from "../../ipc/types";
import { agentOf } from "../../state/agents";
import type { NoticeAction, NoticeLevel } from "../../state/notices";
import { followOpen, type ProjectStoreApi } from "../../state/projectStore";
import { without } from "../../state/perProject";
import { errorText } from "../../ipc/errors";
import type { UsageControl, UsageControlState } from "./usageControl";

export interface IdlePauseState {
  /** Per project: when it was saved by a pause, with nothing done since. */
  saved: Readonly<Record<string, number>>;
}
export type IdlePauseStore = StoreApi<IdlePauseState>;

export interface KeepGoingState {
  byProject: Readonly<Record<string, KeepGoing>>;
}
export type KeepGoingStore = StoreApi<KeepGoingState>;

/** What the Claude widget shows and drops. */
export interface UntoldView {
  waiting(projectId: string): UntoldId[];
  /** The answers Claude Code was told of. */
  told(projectId: string): UntoldId[];
  cancel(projectId: string): void;
}

interface FollowingServices {
  store: ProjectStoreApi;
  listen(on: (event: FollowersEvent) => void): Promise<void>;
  cancelUntold(projectId: string, undo: boolean): Promise<void>;
  goOn(projectId: string): Promise<Given>;
  ignoreUsage(projectId: string, ignore: boolean): Promise<UsageControlView>;
  cancelHeld(projectId: string): Promise<UsageControlView>;
  notify(text: string, level: NoticeLevel, action?: NoticeAction): void;
  /** `of(projectId)` is another now. */
  changed(projectId: string): void;
}

export interface Following {
  /** Undefined: Rust has not said. */
  of(projectId: string): Shown | undefined;
  usageControl: UsageControl;
  idlePause: { store: IdlePauseStore };
  keepGoing: { store: KeepGoingStore };
  untold: UntoldView;
}

/** The same record when nothing changes. */
function put<T>(
  all: Readonly<Record<string, T>>,
  id: string,
  value: T | null,
): Readonly<Record<string, T>> {
  if (value === null) return id in all ? without(all, id) : all;
  return all[id] === value ? all : { ...all, [id]: value };
}

/** The first time only: who sees the agent write by itself wonders why. The user is away then, so it stays. */
const pausedText = (agent: string) =>
  `Kodare asked ${agent} to save the worklog, because nothing happened for a while. Turn it off in Settings › Global › Agent.`;

export function createFollowing(services: FollowingServices): Following {
  const shown = new Map<string, Shown>();
  const usage = createStore<UsageControlState>(() => ({ byProject: {} }));
  const pause: IdlePauseStore = createStore<IdlePauseState>(() => ({ saved: {} }));
  const going: KeepGoingStore = createStore<KeepGoingState>(() => ({ byProject: {} }));

  let pauseSaid = false;
  let wasOpen: ReadonlySet<string> = new Set();
  const putUsage = (id: string, view: UsageControlView | null) =>
    usage.setState((s) => ({ byProject: put(s.byProject, id, view) }));
  const show = (id: string, now: Shown | null) => {
    if (now) shown.set(id, now);
    else shown.delete(id);
    putUsage(id, now?.usage ?? null);
    pause.setState((s) => ({ saved: put(s.saved, id, now?.saved ?? null) }));
    going.setState((s) => ({ byProject: put(s.byProject, id, now?.keepGoing ?? null) }));
  };

  // What comes before the page knows the project, while `project_open` is still to answer, is kept.
  followOpen(services.store, (_, open) => {
    for (const id of wasOpen) if (!open.has(id)) show(id, null);
    wasOpen = open;
  });
  services
    .listen((event) => {
      if (event.kind === "say") {
        services.notify(event.text, event.stays ? "warning" : "info");
        return;
      }
      show(event.id, event.shown);
      if (event.shown?.pausing && !pauseSaid) {
        pauseSaid = true;
        services.notify(pausedText(agentOf(event.id).name), "warning");
      }
      services.changed(event.id);
    })
    .catch((e) =>
      services.notify(`Kodare does not follow ${agentOf(null).name}: ${errorText(e)}`, "error"),
    );

  return {
    of: (id) => shown.get(id),
    usageControl: {
      store: usage,
      ignore: async (id, on) => putUsage(id, await services.ignoreUsage(id, on)),
      cancel: async (id) => putUsage(id, await services.cancelHeld(id)),
      async resume(id) {
        const { why, textTyped } = await services.goOn(id);
        if (why !== null)
          throw new Error(textTyped ? `${why}; the line is in the prompt for you to send` : why);
      },
    },
    idlePause: { store: pause },
    keepGoing: { store: going },
    untold: {
      waiting: (id) => shown.get(id)?.untold ?? [],
      told: (id) => shown.get(id)?.told ?? [],
      cancel(id) {
        const now = shown.get(id);
        if (now) show(id, { ...now, untold: [] });
        services.changed(id);
        const failed = (e: unknown) =>
          services.notify(`Could not change what is told: ${errorText(e)}`, "error");
        services.cancelUntold(id, false).then(
          () =>
            services.notify(`${agentOf(id).name} is not told about it`, "info", {
              label: "Undo",
              run: () => void services.cancelUntold(id, true).catch(failed),
            }),
          failed,
        );
      },
    },
  };
}
