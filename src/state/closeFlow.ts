// Close questions (T-M4-06, AC-M4-09..12, REQ-PER-10, REQ-PRJ-07, REQ-TERM-09, REQ-DOC-14). Before the window or a
// project closes: one question listing the unsaved documents (untitled ones included; and other unsaved work, the
// KODARE.md text in Settings, RV-03) with Save all / Discard /
// Cancel, then one listing the terminals with a running job (Claude Code counts, wherever it runs) with Close anyway /
// Cancel. Save all saves file documents and opens the save dialog for each untitled one; anything not saved keeps
// everything open. While an answer is carried out the dialog stays, its buttons disabled, so nothing can be typed
// that the list does not know about (F-T-M4-06-01). The view is src/ui/CloseDialog.tsx; bootstrap wires it to the
// window and project close.
// Claude's status (T-M4-15, REQ-WLOG-04; order T-SAFE-01, gap assessment S-B1/S-B2/S-A6): the order is
//   1. unsaved documents, 2. running jobs (Claude Code is listed unless its hooks say it is idle at its prompt,
//      T-HOOK-02/J5: busy, asking, unknown after an interrupt, or no hooks at all keep it listed; an idle one
//      with unsent text in its prompt is listed too, as such, PR-B-13),
//   3. only once the user has confirmed the close: Claude Code is asked to save its status, and "Saving Claude's
//      status…" (Close now / Cancel) is shown until that is done; nothing is asked after a save that worked,
//   4. the close: ending the terminals (SIGHUP) ends Claude Code — nothing like `/exit` is typed.
// Cancel at any point, also during or after the save, keeps everything open and Claude Code running; nothing more is
// typed into it. A save that timed out or could not be asked (and why) is said in the dialog, which then waits for
// Close now / Cancel.
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ClaudeStatus, SessionStatus, TerminalRole } from "../ipc/types";
import type { SaveOutcome } from "../terminal/claudeWorklog";
import * as D from "./documents";
import type { DocumentsStoreApi } from "./documentsStore";

export interface UnsavedItem {
  projectId: string;
  project: string;
  id: string;
  title: string;
}

/**
 * Unsaved work that is not a document (RV-03): the KODARE.md text in Settings. Asked about with the documents (Save
 * all / Discard / Cancel); Save all saves it with `save`, and one not saved is shown (`show`) and keeps everything open.
 */
export interface OtherUnsaved {
  /** Unique among the project's documents and other items. */
  id: string;
  title: string;
  /** True when it is saved now; false after a conflict or a failed write (it has said why where it is shown). */
  save(): Promise<boolean>;
  show(): void;
}

/** Which terminal a running job is in: one of the main window's two, or the Documents window's (TASK-000117). */
export type JobTerminal = TerminalRole | "documents";

/** A terminal's status with whose terminal it is, as the close questions read it. */
export type TerminalOfProject = SessionStatus & { projectId: string; role: JobTerminal };

export interface JobItem {
  projectId: string;
  project: string;
  role: JobTerminal;
  /** Claude Code runs in it (otherwise another program). */
  claude: boolean;
  /** Claude Code is idle by its hooks, but its prompt holds text not sent (PR-B-13): the close would lose it. */
  unsent?: boolean;
}

/**
 * `window`: the whole window closes (the list names projects); otherwise one project. `unknown`: the terminals could
 * not be checked (the reason); closing may end running jobs (F-T-M4-06-06).
 */
/** A project whose Claude Code is asked to save its status; `outcome` once the save has ended without success. */
export interface SavingItem {
  projectId: string;
  project: string;
  outcome?: SaveOutcome["state"];
  reason?: string;
}

export type CloseQuestion =
  | { kind: "saving"; window: boolean; items: SavingItem[] }
  | { kind: "unsaved"; window: boolean; items: UnsavedItem[] }
  | {
      kind: "jobs";
      window: boolean;
      items: JobItem[];
      unknown?: string;
      /** What closes, named in the title when it is not Kodare or a project ("the Documents window", TASK-000117). */
      subject?: string;
    };

export type CloseAnswer = "save" | "discard" | "close" | "cancel";

export interface CloseFlowState {
  question: CloseQuestion | null;
  /** An answer is being carried out (saving, checking the terminals): the dialog stays, its buttons disabled. */
  busy: boolean;
  answer(answer: CloseAnswer): void;
}

export type CloseFlowStoreApi = StoreApi<CloseFlowState>;

export interface CloseFlowDeps {
  projects(): readonly { id: string; name: string }[];
  documents(projectId: string): DocumentsStoreApi | undefined;
  /** A project's unsaved work other than documents (RV-03), listed after its documents. */
  other?(projectId: string): readonly OtherUnsaved[];
  /** Shows a document: its project active, Documents visible, its tab active (its save dialog, a failed save). */
  show(projectId: string, docId: string): void;
  /**
   * The status of the projects' terminals now — the Documents window's too (TASK-000117); rejects when they cannot
   * be checked.
   */
  terminals(projectIds: readonly string[]): Promise<TerminalOfProject[]>;
  /**
   * Whether the Claude Code in a terminal session may have unsent text in its prompt (the unsent-input proxy,
   * T-SAFE-02). An idle Claude Code with unsent text is listed with the running jobs (PR-B-13).
   */
  unsent?(sessionId: string): boolean;
  notify(text: string): void;
  /**
   * Asks Claude Code in the projects' Claude terminals to save its status (REQ-WLOG-04), called only after the user
   * confirmed the close: which projects it concerns and a wait that settles with each one's outcome; `stop` ends the
   * wait and any typing not yet done. Null when Claude Code runs in none of them.
   */
  claudeSave?(
    projectIds: readonly string[],
  ): Promise<{ projectIds: string[]; done: Promise<SaveOutcome[]>; stop(): void } | null>;
}

export interface CloseOptions {
  window: boolean;
  /**
   * Called once, before the first question is shown (the window close then stops its timeout). A window close calls
   * it at once, before any step that waits (the terminals' status, the save): the backend's timeout could otherwise
   * close the window in the middle of the flow, without a question (RV-09).
   */
  onAsk?(): Promise<unknown>;
  /** Called when `onAsk` was called and the close goes on (the window close gives its timeout back). */
  onAnswered?(): Promise<unknown>;
}

export interface CloseFlow {
  store: CloseFlowStoreApi;
  /**
   * Asks what is needed before `projectIds` close. True: go ahead (saved or discarded, jobs may end); false: keep
   * everything open. While one close is being asked about, another resolves false at once.
   */
  confirm(projectIds: readonly string[], options: CloseOptions): Promise<boolean>;
  /** Whether a close is being asked about now. */
  asking(): boolean;
}

/**
 * Whether a terminal's foreground program is a job a close would end (Claude Code counts, F-M2-R-01) — except a
 * Claude Code whose hooks say it is idle at its prompt with no background tasks left running (T-HOOK-02, J5).
 * Without hook data, or busy, asking or unknown, it counts as before.
 */
export const isRunningJob = (
  foreground: SessionStatus["foreground"],
  claude?: ClaudeStatus | null,
): boolean =>
  foreground === "other" ||
  (foreground === "claude" && !(claude?.state === "idle" && claude.detail !== "background"));

const itemKey = (i: { projectId: string; id: string }) => `${i.projectId}\0${i.id}`;

/**
 * The question about running jobs, or null when nothing runs: the terminals listed with a job (an idle Claude Code
 * with unsent prompt text too, PR-B-13); a failed check asks anyway, saying so (F-T-M4-06-06). The Documents window
 * asks with it too (TASK-000117).
 */
export async function jobsQuestion(
  terminals: () => Promise<TerminalOfProject[]>,
  names: ReadonlyMap<string, string>,
  window: boolean,
  unsentOf?: (sessionId: string) => boolean,
): Promise<Extract<CloseQuestion, { kind: "jobs" }> | null> {
  try {
    const jobs = (await terminals()).flatMap((s): JobItem[] => {
      const running = isRunningJob(s.foreground, s.claude);
      // Idle by its hooks, but the user's text is still in its prompt: closing would lose it (PR-B-13).
      const unsent = !running && s.foreground === "claude" && !!unsentOf?.(s.sessionId);
      if (!running && !unsent) return [];
      const item: JobItem = {
        projectId: s.projectId,
        project: names.get(s.projectId) ?? "",
        role: s.role,
        claude: s.foreground === "claude",
      };
      return [unsent ? { ...item, unsent: true } : item];
    });
    return jobs.length > 0 ? { kind: "jobs", window, items: jobs } : null;
  } catch (e) {
    const reason =
      e instanceof Error ? e.message : String((e as { message?: unknown })?.message ?? e);
    return { kind: "jobs", window, items: [], unknown: reason };
  }
}

export function createCloseFlow(deps: CloseFlowDeps): CloseFlow {
  let answered: ((answer: CloseAnswer) => void) | null = null;
  const store = createStore<CloseFlowState>()((set, get) => ({
    question: null,
    busy: false,
    answer(answer) {
      const done = answered;
      if (!done || get().busy) return;
      answered = null;
      // Cancel and Close anyway end the questions; Save all and Discard keep the dialog until they are carried out.
      if (answer === "save" || answer === "discard") set({ busy: true });
      else set({ question: null, busy: false });
      done(answer);
    },
  }));
  const ask = (question: CloseQuestion) =>
    new Promise<CloseAnswer>((resolve) => {
      answered = resolve;
      store.setState({ question, busy: false });
    });

  const unsaved = (projectIds: readonly string[]): UnsavedItem[] =>
    deps
      .projects()
      .filter((p) => projectIds.includes(p.id))
      .flatMap((p) => {
        const docs = deps.documents(p.id);
        docs?.getState().flushEdits();
        const documents = (docs?.getState().docs ?? []).filter(D.holdsUnsaved).map((d) => ({
          projectId: p.id,
          project: p.name,
          id: d.id,
          title: D.isDirty(d) ? d.title : `${d.title} (deleted on disk)`,
        }));
        const other = (deps.other?.(p.id) ?? []).map((o) => ({
          projectId: p.id,
          project: p.name,
          id: o.id,
          title: o.title,
        }));
        return [...documents, ...other];
      });

  /** Saves one document; an untitled one through its save dialog. False when it is not saved. */
  const saveOne = async (item: UnsavedItem): Promise<boolean> => {
    const other = deps.other?.(item.projectId).find((o) => o.id === item.id);
    if (other) {
      if (await other.save()) return true;
      other.show();
      return false;
    }
    const docs = deps.documents(item.projectId);
    const doc = docs?.getState().docs.find((d) => d.id === item.id);
    if (!docs || !doc || !D.holdsUnsaved(doc)) return true;
    if (doc.kind === "untitled") {
      // The save dialog takes over: the close question steps aside meanwhile.
      store.setState({ question: null });
      deps.show(item.projectId, item.id);
      const result = await docs.getState().save(item.id);
      if (result !== "needsPath") return result === "saved";
      await new Promise<void>((resolve) => {
        const stop = docs.subscribe((s) => {
          if (s.saveAs === null) {
            stop();
            resolve();
          }
        });
        if (docs.getState().saveAs === null) {
          stop();
          resolve();
        }
      });
      // Saved as a file: the untitled tab is gone (it became the file's tab).
      return !docs.getState().docs.some((d) => d.id === item.id && D.isDirty(d));
    }
    // The same rules as the tab menu's Save all (saveMany, F-M4-A-05).
    const result = (await docs.getState().saveMany([item.id])).get(item.id);
    if (result === "saved" || result === "unchanged") return true;
    // A conflict or a failed write (the store has said why), or still busy: the document is shown.
    if (result === "busy")
      deps.notify(`${item.title} is still being saved; close again when it is done.`);
    deps.show(item.projectId, item.id);
    return false;
  };

  let running = false;
  const run = async (projectIds: readonly string[], options: CloseOptions): Promise<boolean> => {
    let asked = false;
    const hold = async () => {
      if (!asked) {
        asked = true;
        await options.onAsk?.().catch(() => undefined);
      }
    };
    const askFirst = async (question: CloseQuestion) => {
      await hold();
      return ask(question);
    };
    // A window close holds first (RV-09); when no question turns out to be needed, `onAnswered` below gives the
    // timeout back for the flush.
    if (options.window) await hold();
    // Unsaved documents; asked again for any that became unsaved while the answer was carried out (F-T-M4-06-01).
    const discarded = new Set<string>();
    for (;;) {
      const documents = unsaved(projectIds).filter((i) => !discarded.has(itemKey(i)));
      if (documents.length === 0) break;
      const answer = await askFirst({ kind: "unsaved", window: options.window, items: documents });
      if (answer === "cancel") return false;
      if (answer === "discard") documents.forEach((i) => discarded.add(itemKey(i)));
      else for (const item of documents) if (!(await saveOne(item))) return false;
    }
    // Always asked: the answer also records each terminal's directory (AC-M4-12). A failed check asks anyway.
    const names = new Map(deps.projects().map((p) => [p.id, p.name]));
    const question = await jobsQuestion(
      () => deps.terminals(projectIds),
      names,
      options.window,
      deps.unsent,
    );
    if (question && (await askFirst(question)) !== "close") return false;
    // Confirmed: only now is Claude Code asked to save its status (S-B2), while everything is still open.
    const save = await deps.claudeSave?.(projectIds).catch(() => null);
    if (save) {
      const items: SavingItem[] = save.projectIds.map((id) => ({
        projectId: id,
        project: names.get(id) ?? "",
      }));
      // The hold first (a window close has it already), so the question is shown at once and never after the save
      // ended (F-T-M4-15-05).
      await hold();
      const answer = await Promise.race([
        ask({ kind: "saving", window: options.window, items }),
        save.done,
      ]);
      // Close now, Cancel or done: nothing more is typed into Claude Code.
      save.stop();
      if (answer === "cancel") return false;
      if (typeof answer !== "string") {
        const failed = answer.filter((o) => o.state !== "saved");
        if (failed.length > 0) {
          // Timed out or not asked: said, and the user decides (S-A6, AC-M4-27).
          const byId = new Map(answer.map((o) => [o.projectId, o]));
          const shown = items.map((i) => ({
            ...i,
            outcome: byId.get(i.projectId)?.state ?? "notAsked",
            reason: byId.get(i.projectId)?.reason,
          }));
          if ((await ask({ kind: "saving", window: options.window, items: shown })) !== "close")
            return false;
        } else {
          // Saved: the close goes on without another question (the user, 2026-11-27).
          answered = null;
          store.setState({ question: null, busy: false });
        }
      }
    }
    if (asked) await options.onAnswered?.().catch(() => undefined);
    return true;
  };

  return {
    store,
    asking: () => running,
    async confirm(projectIds, options) {
      if (running) return false;
      running = true;
      try {
        return await run(projectIds, options);
      } finally {
        running = false;
        answered = null;
        store.setState({ question: null, busy: false });
      }
    },
  };
}
