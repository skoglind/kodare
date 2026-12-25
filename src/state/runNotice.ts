// `run_status` answers once per run.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { RunStatus } from "../ipc/types";

interface RunNotice {
  kind: "unclean" | "sessionEnd" | "pageReloaded";
  text: string;
  diagnostics: boolean;
}

export interface RunNoticeState {
  notice: RunNotice | null;
  dismiss(): void;
}

export type RunNoticeStoreApi = StoreApi<RunNoticeState>;

const lostNow = (draftsOn: boolean) => (draftsOn ? "" : " Unsaved changes are lost.");

/** WebKit's reason, in words. */
function why(reason: string): string {
  if (reason === "crashed") return " (its web process crashed)";
  if (reason === "exceeded-memory-limit") return " (it used too much memory)";
  return "";
}

function runNoticeOf(status: RunStatus, draftsOn: boolean): RunNotice | null {
  // A stopped page is the newer event: the previous run was told to the page before it.
  if (status.pageEnd)
    return {
      kind: "pageReloaded",
      text: `Kodare's page stopped${why(status.pageEnd.reason)} and was reloaded; the terminals go on.${lostNow(draftsOn)}`,
      diagnostics: true,
    };
  const p = status.previous;
  if (!p) return null;
  if (p.end === "sessionEnd") {
    if (p.lostUnsaved <= 0) return null;
    const n = p.lostUnsaved;
    return {
      kind: "sessionEnd",
      text:
        `A logout or shutdown closed Kodare; unsaved text in ${n} ` +
        `place${n === 1 ? "" : "s"} is lost.`,
      diagnostics: false,
    };
  }
  return {
    kind: "unclean",
    text: `Kodare did not close properly.${lostNow(draftsOn)}`,
    diagnostics: true,
  };
}

interface RunNoticeServices {
  status(): Promise<RunStatus>;
  draftsOn(): boolean;
}

export function createRunNotice(services: RunNoticeServices): {
  store: RunNoticeStoreApi;
  /** Asks at once, shows when `settingsLoaded` settles. */
  start(settingsLoaded: Promise<void>): Promise<void>;
} {
  const store = createStore<RunNoticeState>()((set) => ({
    notice: null,
    dismiss: () => set({ notice: null }),
  }));
  return {
    store,
    async start(settingsLoaded) {
      let status: RunStatus;
      try {
        status = await services.status();
      } catch {
        // Without the answer there is nothing to say; the backend logged what it knows.
        return;
      }
      await settingsLoaded.catch(() => undefined);
      const notice = runNoticeOf(status, services.draftsOn());
      if (notice) store.setState({ notice });
    },
  };
}
