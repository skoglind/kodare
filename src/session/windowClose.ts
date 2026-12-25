import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import type { FormWindow } from "../ipc/types";
import { isKept, type CloseFlow, type OtherUnsaved } from "../state/closeFlow";
import { NOTHING_KEPT, unkeptCount, type DraftKeeper } from "../state/drafts";
import type { NoticeLevel } from "../state/notices";
import type { Persistence } from "../state/persistence";
import type { ProjectStoreApi } from "../state/projectStore";
import type { ProjectSession } from "./projectSession";

interface WindowCloseDeps {
  ipc: Pick<Ipc, "windowCloseListen" | "windowCloseCancel" | "windowCloseHold" | "runUnsavedLost">;
  store: ProjectStoreApi;
  sessions: ReadonlyMap<string, ProjectSession>;
  closeFlow: CloseFlow;
  persistence: Persistence;
  /** A failure stops nothing. */
  flush: readonly (() => Promise<unknown>)[];
  keepDrafts(): boolean;
  /** The other windows that have written what they hold of the project now. */
  keptInWindows(projectId: string): Promise<readonly FormWindow[]>;
  /** Unsaved work besides the documents. */
  other(projectId: string): readonly OtherUnsaved[];
  notify(text: string, level?: NoticeLevel): void;
}

export function listenForClose(deps: WindowCloseDeps): () => Promise<void> {
  const { ipc, store, sessions, closeFlow, persistence, notify } = deps;
  const draftKeepers = () =>
    [...sessions.values()].flatMap((s) => (s.draftKeeper ? [s.draftKeeper] : []));
  const flushAll = () => deps.flush.map((flush) => flush().catch(() => undefined));
  const keepOpen = () =>
    ipc
      .windowCloseCancel()
      .catch((e) => notify(`Could not keep the window open: ${toIpcError(e).message}`));

  const closeRequested = async () => {
    if (closeFlow.asking()) {
      await keepOpen();
      notify("Kodare is already closing something. Close the window again when that is done.");
      return;
    }
    const go = await closeFlow.confirm(
      store.getState().projects.map((p) => p.id),
      {
        window: true,
        onAsk: () =>
          ipc
            .windowCloseHold(true)
            .catch((e) =>
              notify(`The window may close before you answer: ${toIpcError(e).message}`),
            ),
        // The flush below has the backend's timeout again.
        onAnswered: () => ipc.windowCloseHold(false),
      },
    );
    if (!go) return void (await keepOpen());
    const leave = deps.keepDrafts()
      ? (k: DraftKeeper) => k.leaveKept()
      : (k: DraftKeeper) => k.discardWritten();
    await Promise.all([...draftKeepers().map(leave), ...flushAll()]);
    await persistence.closeRequested();
  };
  // The session ends: nobody can answer a question, so none is asked and nothing is typed into
  // Claude Code. The backend closes after its deadline either way.
  const sessionEnded = async () => {
    for (const s of sessions.values()) s.docs.getState().flushEdits();
    // The backend leaves the count in its running marker, so the next start says so.
    const keep = deps.keepDrafts();
    const countLost = async () => {
      const counts = [...sessions.values()].map(async (s) => {
        const windows = await deps.keptInWindows(s.id);
        const kept = { ...NOTHING_KEPT, forms: keep, windows };
        const other = deps.other(s.id).filter((o) => !isKept(o, kept));
        return unkeptCount(s.docs.getState().docs, keep) + other.length;
      });
      const lost = (await Promise.all(counts)).reduce((sum, n) => sum + n, 0);
      if (lost > 0) await ipc.runUnsavedLost(lost).catch(() => undefined);
    };
    await Promise.all([countLost(), ...draftKeepers().map((k) => k.flush()), ...flushAll()]);
    await persistence.closeRequested();
  };
  ipc
    .windowCloseListen(
      (reason) => void (reason === "sessionEnd" ? sessionEnded() : closeRequested()),
    )
    .catch((e) =>
      notify(`Pending changes may be lost on close: ${toIpcError(e).message}`, "error"),
    );
  return closeRequested;
}
