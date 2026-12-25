import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import { fileDocId, isRemoteView } from "../state/documents";
import type { ProjectStoreApi } from "../state/projectStore";
import { restorableRecents, restorableTabs } from "../state/restore";
import { shownPath } from "../state/wirePath";
import { isRecord } from "../state/keptView";
import { restorePlace } from "../state/tabPlaces";
import { viewsOf } from "../state/viewState";
import type { ProjectSession } from "./projectSession";

interface RestoreDeps {
  ipc: Pick<Ipc, "fsStat">;
  store: ProjectStoreApi;
  notify(text: string): void;
  done(session: ProjectSession): void;
}

/**
 * Paths the guard refuses are dropped silently, missing files with a notice; other errors open the
 * tab, which shows them. Resolves when the tabs are there, their files perhaps not read yet.
 */
export function restoreDocuments(deps: RestoreDeps, session: ProjectSession): Promise<void> {
  const { ipc, store, notify } = deps;
  const projectId = session.id;
  const docs = session.docs;
  const project = store.getState().projects.find((p) => p.id === projectId);
  if (!project) return Promise.resolve();
  store.getState().setRecents(projectId, restorableRecents(project.state.quickOpen?.recents));
  const { tabs, active } = restorableTabs(project.state.documents);
  if (tabs.length === 0) return Promise.resolve();
  const idOf = (t: (typeof tabs)[number]): string =>
    t.view !== null ? t.path : fileDocId(t.path, t.root);
  session.restore = "running";
  const places = isRecord(session.savedView.tabs) ? session.savedView.tabs : {};
  const place = (id: string) => {
    const doc = docs.getState().docs.find((d) => d.id === id);
    if (doc && Object.hasOwn(places, id)) restorePlace(projectId, doc, places[id]);
  };
  const activeBefore = docs.getState().activeId;
  return Promise.all(
    tabs.map((t) =>
      t.view !== null
        ? Promise.resolve("ok" as const)
        : ipc.fsStat(projectId, t.path, t.root ?? "project").then(
            (stat) => (stat.kind === "file" ? "ok" : "gone"),
            (e: unknown) => {
              const kind = toIpcError(e).kind;
              if (kind === "NotFound" || kind === "NotADirectory") return "gone";
              if (kind === "Unavailable" && t.root === "aiWorkspace") return "refused";
              return kind === "OutsideRoot" || kind === "InvalidName" || kind === "Invalid"
                ? "refused"
                : "ok";
            },
          ),
    ),
  )
    .then((results) => {
      if (session.disposed) return;
      const chosen = docs.getState().activeId !== activeBefore ? docs.getState().activeId : null;
      const gone: string[] = [];
      // Only the last saved preview tab keeps the flag, and only if no tab the user opened
      // meanwhile is a preview.
      const userPreview = docs.getState().docs.some((d) => d.preview);
      let previewAt = -1;
      if (!userPreview)
        tabs.forEach((t, i) => {
          if (t.preview && results[i] === "ok") previewAt = i;
        });
      session.restore = "opening";
      try {
        tabs.forEach((t, i) => {
          if (results[i] === "ok" && t.view !== null) {
            // A cloned repository's project.json does not choose what remote content Kodare fetches
            // on open: it waits for a click.
            if (isRemoteView(t.view)) viewsOf(projectId).heldPages.add(`view:${t.view}`);
            docs.getState().openView(t.view, true, i === previewAt);
            place(idOf(t));
          } else if (results[i] === "ok") {
            // A restored HTML page waits for "Run page" like every opened page.
            docs.getState().open(t.path, {
              ...(t.mode ? { mode: t.mode } : {}),
              defer: true,
              ...(i === previewAt ? { preview: true } : {}),
              ...(t.root ? { root: t.root } : {}),
            });
            docs.getState().setScroll(idOf(t), t.scrollTop);
            if (t.tree) docs.getState().setTree(idOf(t), t.tree);
            place(idOf(t));
          } else if (results[i] === "gone") {
            gone.push(shownPath(t.path));
          }
        });
        const savedActive =
          active !== null && results[tabs.findIndex((t) => idOf(t) === active)] === "ok"
            ? active
            : null;
        // Activating a tab that is gone would leave the active one unread.
        const open = (id: string | null) =>
          id !== null && docs.getState().docs.some((d) => d.id === id);
        const target = [chosen, savedActive].find(open) ?? docs.getState().activeId;
        if (target !== null) docs.getState().activate(target);
      } finally {
        session.restore = "running";
      }
      if (gone.length > 0) {
        const names = gone.length > 5 ? [...gone.slice(0, 5), `and ${gone.length - 5} more`] : gone;
        notify(`${project.name}: closed tabs of files that no longer exist: ${names.join(", ")}`);
      }
    })
    .finally(() => {
      session.restore = "no";
      if (!session.disposed) deps.done(session);
    });
}
