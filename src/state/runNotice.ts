// How Kodare's last run or its page ended (T-INV-16, STAB-03): one notice at start, from the backend's `run_status`
// (told once per run). Three cases:
// - the previous run did not close properly (its running marker was left: a crash, a kill, a power loss);
// - a logout or shutdown closed it with unsaved documents that were not kept as drafts (the page reported how many);
// - this page replaces one whose web process stopped (the backend reloaded it).
// A crash or a stopped page offers Copy diagnostics. While drafts are off and were never offered, the notice offers
// to keep them from now on — once (DEC-000015 `drafts_default`: off by default, offered in the message after a crash);
// the offer counts as made when it is shown.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { RunStatus } from "../ipc/types";

export interface RunNotice {
  kind: "unclean" | "sessionEnd" | "pageReloaded";
  text: string;
  /** Copy diagnostics belongs on it (a crash, a stopped page). */
  diagnostics: boolean;
  /** "Keep drafts" is offered: drafts are off and were never offered. */
  offerDrafts: boolean;
}

export type DraftsOffer =
  { kind: "idle" } | { kind: "saving" } | { kind: "on" } | { kind: "failed"; message: string };

export interface RunNoticeState {
  notice: RunNotice | null;
  drafts: DraftsOffer;
  dismiss(): void;
  /** Turns on `documents.keepDrafts`. */
  keepDrafts(): Promise<void>;
}

export type RunNoticeStoreApi = StoreApi<RunNoticeState>;

export const DRAFTS_OFFER =
  "Kodare can keep drafts of unsaved documents from now on, so a crash or a logout does not lose them (Settings › Global › Editor and documents).";

const lostNow = (draftsOn: boolean) =>
  draftsOn
    ? "Drafts of unsaved documents, if any were kept, are offered in Documents."
    : "Changes to documents that were not saved are lost.";

/** Why the page stopped, in words (WebKit's reason). */
function why(reason: string): string {
  if (reason === "crashed") return " (its web process crashed)";
  if (reason === "exceeded-memory-limit") return " (it used too much memory)";
  return "";
}

/** The notice for `status`, with drafts on or off now; null when there is nothing to say. */
export function runNoticeOf(status: RunStatus, draftsOn: boolean): RunNotice | null {
  const offerDrafts = !draftsOn && !status.draftsOffered;
  // A stopped page is the newer event: it is told first (the previous run was told to the page before it).
  if (status.pageEnd)
    return {
      kind: "pageReloaded",
      text: `Kodare's page stopped${why(status.pageEnd.reason)} and was reloaded; the terminals were started anew. ${lostNow(draftsOn)}`,
      diagnostics: true,
      offerDrafts,
    };
  const p = status.previous;
  if (!p) return null;
  if (p.end === "sessionEnd") {
    if (p.lostUnsaved <= 0) return null;
    const n = p.lostUnsaved;
    return {
      kind: "sessionEnd",
      text:
        `A logout or shutdown closed Kodare with ${n} unsaved document${n === 1 ? "" : "s"}; ` +
        `${n === 1 ? "its" : "their"} changes were lost.`,
      diagnostics: false,
      offerDrafts,
    };
  }
  return {
    kind: "unclean",
    text: `Kodare did not close properly the last time it ran. ${lostNow(draftsOn)}`,
    diagnostics: true,
    offerDrafts,
  };
}

export interface RunNoticeServices {
  status(): Promise<RunStatus>;
  /** Whether drafts are on (read once the settings are loaded). */
  draftsOn(): boolean;
  turnOnDrafts(): Promise<void>;
  /** Records that drafts were offered (once). */
  offered(): Promise<void>;
}

export function createRunNotice(services: RunNoticeServices): {
  store: RunNoticeStoreApi;
  /** Asks the backend at once (the answer is given once per run) and shows the notice when `settingsLoaded` settles. */
  start(settingsLoaded: Promise<void>): Promise<void>;
} {
  const store = createStore<RunNoticeState>()((set, get) => ({
    notice: null,
    drafts: { kind: "idle" },
    dismiss: () => set({ notice: null }),
    async keepDrafts() {
      const d = get().drafts.kind;
      if (d === "saving" || d === "on") return;
      set({ drafts: { kind: "saving" } });
      try {
        await services.turnOnDrafts();
        set({ drafts: { kind: "on" } });
      } catch (e) {
        set({ drafts: { kind: "failed", message: toIpcError(e).message } });
      }
    },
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
      if (!notice) return;
      store.setState({ notice });
      if (notice.offerDrafts) await services.offered().catch(() => undefined);
    },
  };
}
