// What the Decision Inbox and Tasks windows have in common. The main window reports its open projects
// and active tab as a whole snapshot each time. The shown project follows the active tab unless it is
// pinned (follow.ts). Closing with unsaved text makes the backend ask this page first (`closeAsked`
// grows): it asks the user only about what is not kept.
import type { StoreApi } from "zustand/vanilla";
import type { SideProject, SideSnapshot } from "../ipc/types";
import { followAgents } from "../state/agents";
import { followProject, newFollowMemory, type FollowRequest } from "./follow";
import {
  changeAlwaysOnTop,
  closeWindow,
  listenOnce,
  type WindowLink,
  type WindowNotices,
} from "./secondaryWindow";

export interface SideWindowServices<Q> {
  listen(onChange: (snapshot: SideSnapshot<Q>) => void): Promise<void>;
  setAlwaysOnTop(on: boolean): Promise<void>;
  close(): Promise<void>;
  /** The page works, and asks about its unsaved text itself. */
  closeHeard(): Promise<void>;
  /** As `WindowForms.settle`. */
  settle(): Promise<string[]>;
}

export interface SideWindowState<Q> extends WindowNotices {
  link: WindowLink;
  /** In tab order. */
  projects: readonly SideProject[];
  /** The main window's active project. */
  active: string | null;
  /** Null when none is open. */
  current: string | null;
  /** Stays on `current` instead of following the active tab. */
  pinned: boolean;
  alwaysOnTop: boolean;
  /** Closing the window waits for the user: unsaved text would be lost. */
  closeAsked: boolean;
  /** Its projects, while `closeAsked`. */
  unkept: readonly string[];
  start(): Promise<void>;
  /** Gives the project that a new request asks for by name. */
  apply(snapshot: SideSnapshot<Q>): string | null;
  /** Pins the window when `projectId` is not the active one. */
  choose(projectId: string): void;
  setPinned(pinned: boolean): void;
  setAlwaysOnTop(on: boolean): Promise<void>;
  close(): void;
  /** The close question answered "Cancel". */
  keepOpen(): void;
}

export function sideWindow<Q extends FollowRequest>(
  store: StoreApi<SideWindowState<Q>>,
  services: SideWindowServices<Q>,
): SideWindowState<Q> {
  const { setState: set, getState: get } = store;
  /** The last request acted on and a command-line root not open yet. */
  const follow = newFollowMemory();
  /** The last close question acted on. */
  let closeSeq = 0;

  return {
    link: { kind: "connecting" },
    projects: [],
    active: null,
    current: null,
    pinned: false,
    alwaysOnTop: false,
    closeAsked: false,
    unkept: [],
    notice: null,
    start: listenOnce(
      () => services.listen((s) => void get().apply(s)),
      (link) => set({ link }),
    ),
    apply(snapshot) {
      const { requested, ...shown } = followProject(snapshot, get(), follow);
      if (snapshot.closeAsked > closeSeq) {
        closeSeq = snapshot.closeAsked;
        services.closeHeard().catch(() => undefined);
        void services.settle().then(
          (unkept) => {
            if (unkept.length > 0) set({ closeAsked: true, unkept });
            else get().close();
          },
          // Not known to be kept, so the window asks.
          () => set({ closeAsked: true, unkept: get().projects.map((p) => p.id) }),
        );
      }
      followAgents(snapshot.projects);
      set({ ...shown, projects: snapshot.projects, alwaysOnTop: snapshot.alwaysOnTop });
      return requested;
    },
    choose(projectId) {
      const s = get();
      if (!s.projects.some((p) => p.id === projectId)) return;
      set({ current: projectId, pinned: s.pinned || projectId !== s.active });
    },
    setPinned(pinned) {
      const s = get();
      if (pinned) set({ pinned: true });
      else set({ pinned: false, current: s.active ?? s.current });
    },
    setAlwaysOnTop: (on) => changeAlwaysOnTop(store, (v) => services.setAlwaysOnTop(v), on),
    notify: (text, level = "warning", action) => set({ notice: { text, level, action } }),
    close() {
      set({ closeAsked: false });
      closeWindow(() => services.close(), get().notify);
    },
    keepOpen() {
      set({ closeAsked: false });
    },
  };
}
