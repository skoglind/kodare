import type { StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { SideProject } from "../ipc/types";
import type { Notice, NoticeAction, NoticeLevel } from "../state/notices";

export type WindowLink =
  { kind: "connecting" } | { kind: "live" } | { kind: "failed"; message: string };

interface WindowProjects {
  projects: readonly SideProject[];
  current: string | null;
}

/** One at a time: the newest. */
export interface WindowNotices {
  notice: Pick<Notice, "text" | "level" | "action"> | null;
  /** A warning unless `level` says otherwise. */
  notify(text: string, level?: NoticeLevel, action?: NoticeAction): void;
}

interface WindowOptions extends WindowNotices {
  alwaysOnTop: boolean;
}

export const currentProject = (s: WindowProjects): SideProject | null =>
  s.projects.find((p) => p.id === s.current) ?? null;

export function listenOnce(
  listen: () => Promise<void>,
  setLink: (link: WindowLink) => void,
): () => Promise<void> {
  let started: Promise<void> | null = null;
  return () =>
    (started ??= Promise.resolve()
      .then(listen)
      .then(
        () => setLink({ kind: "live" }),
        (e: unknown) => setLink({ kind: "failed", message: toIpcError(e).message }),
      ));
}

export async function changeAlwaysOnTop(
  store: StoreApi<WindowOptions>,
  save: (alwaysOnTop: boolean) => Promise<void>,
  alwaysOnTop: boolean,
): Promise<void> {
  const before = store.getState().alwaysOnTop;
  store.setState({ alwaysOnTop });
  try {
    await save(alwaysOnTop);
  } catch (e) {
    store.setState({ alwaysOnTop: before });
    store.getState().notify(`Could not change the window option: ${toIpcError(e).message}`);
  }
}

export function closeWindow(close: () => Promise<void>, notify: WindowNotices["notify"]): void {
  Promise.resolve()
    .then(close)
    .catch((e: unknown) => notify(`The window could not be closed: ${toIpcError(e).message}`));
}

export function trackProjects(
  store: StoreApi<{ projects: readonly SideProject[] }>,
  track: (id: string) => void,
  forget: (id: string) => void,
): void {
  const tracked = new Set<string>();
  store.subscribe((s, prev) => {
    if (s.projects === prev.projects) return;
    const open = new Set(s.projects.map((p) => p.id));
    for (const id of open)
      if (!tracked.has(id)) {
        tracked.add(id);
        track(id);
      }
    for (const id of [...tracked])
      if (!open.has(id)) {
        tracked.delete(id);
        forget(id);
      }
  });
}
