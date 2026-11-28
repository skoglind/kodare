// The Decision Inbox window's own state (T-M7-06; D-160, D-164, AC-M7-12): which project it shows and which decision
// is selected there. The main window reports its open projects and its active tab through the backend
// (`inbox_sync` → this window's `inbox_listen` channel, as a whole snapshot each time).
//
// - **Follow** (the default): the window shows the main window's active project and switches with the project tab.
//   **Pinned**: it stays on its project whatever tab is active. Choosing another project in the switcher pins it
//   (following would take it back at the next tab change); turning "Follow the active tab" on again shows the active
//   one at once.
// - An **open request** (the widget's "Open Inbox window" names its project; `kodare --decisions <dir>` a root) is
//   acted on once per `seq`: the window shows that project. A root waits until that project is open in the main
//   window (the same command line opens it there).
// - Only open projects: when the shown project closes, the window shows the active one (and follows again), or none.
// - The selection is kept per project, so switching back returns to the same decision.
// - **Unsent answers** (T-M7-07): the page reports them (`drafts`); closing the window with any makes the backend
//   ask the page first (`closeAsked` grows): the window asks the user, and "Discard and close" reports none and
//   closes again. A request may name a decision (the main window's close question showing one): it is selected.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { InboxDraft, InboxProject, InboxSnapshot } from "../ipc/types";

export interface InboxServices {
  listen(onChange: (snapshot: InboxSnapshot) => void): Promise<void>;
  /** The project shown now (the window title names it). */
  showing(projectId: string | null): Promise<void>;
  setOptions(alwaysOnTop: boolean, reopenAtStart: boolean): Promise<void>;
  close(): Promise<void>;
  /** The decisions holding an unsent answer now (whole list). */
  drafts(drafts: InboxDraft[]): Promise<void>;
  /** A project file named in a decision, opened in the main window's Documents. */
  openFile(projectId: string, path: string, line: number | null): Promise<void>;
}

export type InboxLink =
  | { kind: "connecting" }
  | { kind: "live" }
  /** The channel could not be set up: the window cannot know the open projects. */
  | { kind: "failed"; message: string };

export interface InboxState {
  link: InboxLink;
  /** The main window's open projects in tab order. */
  projects: readonly InboxProject[];
  /** The main window's active project. */
  active: string | null;
  /** The project shown; null when none is open. */
  current: string | null;
  /** Stays on `current` instead of following the active tab. */
  pinned: boolean;
  /** The decision selected per project. */
  selected: Readonly<Record<string, string>>;
  alwaysOnTop: boolean;
  reopenAtStart: boolean;
  /** Why the last change of an option failed. */
  optionsError: string | null;
  /** Closing the window waits for the user: unsent answers would be lost. */
  closeAsked: boolean;
  /** Why the last file link could not be opened. */
  fileError: string | null;
  /** Subscribes to the backend's channel (once). */
  start(): Promise<void>;
  /** A snapshot from the backend (exposed for tests). */
  apply(snapshot: InboxSnapshot): void;
  /** The project switcher: shows `projectId` (pinned when it is not the active one). */
  choose(projectId: string): void;
  /** Follow the active tab (false) or stay on the shown project (true). */
  setPinned(pinned: boolean): void;
  /** Selects a decision of the shown project (null: none). */
  select(decisionId: string | null): void;
  setOptions(change: { alwaysOnTop?: boolean; reopenAtStart?: boolean }): Promise<void>;
  close(): void;
  /** Keep the window open (the close question answered "Keep"). */
  keepOpen(): void;
  /** Close it now, the unsent answers dropped (the caller discards its drafts first). */
  closeDiscarding(): Promise<void>;
  /** Opens a project file in the main window's Documents; a failure is kept in `fileError`. */
  openFile(projectId: string, path: string, line: number | null): Promise<void>;
}

export type InboxStore = StoreApi<InboxState>;

export function createInboxState(services: InboxServices): InboxStore {
  let started: Promise<void> | null = null;
  /** The last request acted on. */
  let seq = 0;
  /** A command-line root not open yet. */
  let waitingRoot: string | null = null;
  /** The title last reported. */
  let titled: string | null | undefined;
  /** The last close question acted on. */
  let closeSeq = 0;

  const store = createStore<InboxState>()((set, get) => {
    const report = () => {
      const current = get().current;
      if (current === titled) return;
      titled = current;
      Promise.resolve()
        .then(() => services.showing(current))
        .catch(() => undefined);
    };

    return {
      link: { kind: "connecting" },
      projects: [],
      active: null,
      current: null,
      pinned: false,
      selected: {},
      alwaysOnTop: false,
      reopenAtStart: false,
      optionsError: null,
      closeAsked: false,
      fileError: null,
      start() {
        started ??= Promise.resolve()
          .then(() => services.listen((s) => get().apply(s)))
          .then(
            () => set({ link: { kind: "live" } }),
            (e: unknown) => set({ link: { kind: "failed", message: toIpcError(e).message } }),
          );
        return started;
      },
      apply(snapshot) {
        const { projects, active } = snapshot;
        const open = (id: string | null | undefined): id is string =>
          !!id && projects.some((p) => p.id === id);
        let { current, pinned } = get();
        let selected = get().selected;
        const request = snapshot.request;
        if (request && request.seq > seq) {
          seq = request.seq;
          waitingRoot = null;
          if (open(request.projectId)) {
            current = request.projectId;
            // Asked for by name: it stays even when another tab is active.
            if (current !== active) pinned = true;
            if (request.decisionId) selected = { ...selected, [current]: request.decisionId };
          } else if (request.root !== null) waitingRoot = request.root;
        }
        const asked = (snapshot.closeAsked ?? 0) > closeSeq;
        if (asked) closeSeq = snapshot.closeAsked;
        if (waitingRoot !== null) {
          const match = projects.find((p) => p.root === waitingRoot);
          if (match) {
            current = match.id;
            waitingRoot = null;
            // The command line asked for this one: it stays even when another tab is active.
            pinned = match.id !== active;
          }
        }
        if (!open(current) || (!pinned && open(active))) {
          if (!open(current)) pinned = false;
          current = open(active) ? active : (projects[0]?.id ?? null);
        }
        set({
          projects,
          active: open(active) ? active : null,
          current,
          pinned,
          alwaysOnTop: snapshot.alwaysOnTop,
          reopenAtStart: snapshot.reopenAtStart,
          // Closed projects' selections go.
          selected: Object.fromEntries(Object.entries(selected).filter(([id]) => open(id))),
          ...(asked ? { closeAsked: true } : {}),
        });
        report();
      },
      choose(projectId) {
        const s = get();
        if (!s.projects.some((p) => p.id === projectId)) return;
        set({ current: projectId, pinned: s.pinned || projectId !== s.active });
        report();
      },
      setPinned(pinned) {
        const s = get();
        if (pinned) set({ pinned: true });
        else set({ pinned: false, current: s.active ?? s.current });
        report();
      },
      select(decisionId) {
        const { current, selected } = get();
        if (current === null) return;
        const next = { ...selected };
        if (decisionId === null) delete next[current];
        else next[current] = decisionId;
        set({ selected: next });
      },
      async setOptions(change) {
        const s = get();
        const alwaysOnTop = change.alwaysOnTop ?? s.alwaysOnTop;
        const reopenAtStart = change.reopenAtStart ?? s.reopenAtStart;
        set({ alwaysOnTop, reopenAtStart, optionsError: null });
        try {
          await services.setOptions(alwaysOnTop, reopenAtStart);
        } catch (e) {
          // Back to what the backend has.
          set({
            alwaysOnTop: s.alwaysOnTop,
            reopenAtStart: s.reopenAtStart,
            optionsError: toIpcError(e).message,
          });
        }
      },
      close() {
        Promise.resolve()
          .then(() => services.close())
          .catch(() => undefined);
      },
      keepOpen() {
        set({ closeAsked: false });
      },
      async closeDiscarding() {
        set({ closeAsked: false });
        // In this order: the backend lets the window close only once it holds no unsent answer.
        await services.drafts([]).catch(() => undefined);
        await services.close().catch(() => undefined);
      },
      async openFile(projectId, path, line) {
        set({ fileError: null });
        try {
          await services.openFile(projectId, path, line);
        } catch (e) {
          set({ fileError: `Could not open ${path} in Kodare: ${toIpcError(e).message}` });
        }
      },
    };
  });
  return store;
}

/** The shown project, when one is. */
export const currentProject = (s: InboxState): InboxProject | null =>
  s.projects.find((p) => p.id === s.current) ?? null;
