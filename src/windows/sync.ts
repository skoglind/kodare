// Sent whether or not the window is open: the backend keeps the latest for when it opens.
import type { StoreApi } from "zustand/vanilla";
import type { SideProject } from "../ipc/types";
import { agentOf, isDeaf, projectAgents } from "../state/agents";
import type { OpenProject } from "../state/projects";

interface ProjectsView {
  projects: readonly OpenProject[];
  activeId: string | null;
}

const key = (projects: SideProject[], active: string | null) =>
  JSON.stringify([projects.map((p) => [p.id, p.name, p.root, p.agent, p.deaf]), active]);

/**
 * After a reload the store starts empty, and an empty list would make the Decision Inbox window drop its
 * unsent answers, pin and selection: `ready` waits for the start-up projects.
 */
export function reportProjects<S extends ProjectsView>(
  store: StoreApi<S>,
  send: (projects: SideProject[], active: string | null) => Promise<void>,
  ready?: Promise<unknown>,
): () => void {
  if (ready) {
    let stop: (() => void) | null = null;
    let stopped = false;
    void ready
      .catch(() => undefined)
      .then(() => {
        if (!stopped) stop = reportProjects(store, send);
      });
    return () => {
      stopped = true;
      stop?.();
    };
  }
  let sent: string | null = null;
  const push = (s: ProjectsView) => {
    const projects = s.projects.map((p) => ({
      id: p.id,
      name: p.name,
      root: p.root,
      agent: agentOf(p.id).id,
      ...(isDeaf(p.id) && { deaf: true }),
    }));
    const k = key(projects, s.activeId);
    if (k === sent) return;
    sent = k;
    // A failure only means the Decision Inbox window does not follow.
    send(projects, s.activeId).catch(() => undefined);
  };
  push(store.getState());
  const ends = [
    store.subscribe((s, before) => {
      if (s.projects !== before.projects || s.activeId !== before.activeId) push(s);
    }),
    projectAgents.subscribe(() => push(store.getState())),
  ];
  return () => ends.forEach((end) => end());
}
