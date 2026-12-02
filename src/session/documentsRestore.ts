// Restoring a project's documents (T-M3-13, AC-M3-27): its saved file tabs and Ctrl+P recents from project.json.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import { fileDocId, rootArg } from "../state/documents";
import type { ProjectStoreApi } from "../state/projectStore";
import { restorableRecents, restorableTabs } from "../state/restore";
import { shownPath } from "../state/wirePath";
import { viewsOf } from "../ui/documents/viewState";
import type { ProjectSession } from "./projectSession";

export interface RestoreDeps {
  ipc: Pick<Ipc, "fsStat">;
  store: ProjectStoreApi;
  notify(text: string): void;
  /** Called when the restore is over (finished or stopped): the tabs are saved again. */
  done(session: ProjectSession): void;
}

/**
 * Reopens the saved file tabs in their order with mode and scroll, then the saved active tab (unless the user chose
 * a tab meanwhile, F-T-M3-13-03). Tabs are read when first shown (F-T-M3-13-06). Files that no longer exist are
 * dropped with a notice; paths the guard refuses are dropped silently (REQ-SEC-04); other errors open the tab, which
 * shows them (F-T-M3-13-04). Nothing is saved while it runs (`session.restoring`).
 */
export function restoreDocuments(deps: RestoreDeps, session: ProjectSession): void {
  const { ipc, store, notify } = deps;
  const projectId = session.id;
  const docs = session.docs;
  const project = store.getState().projects.find((p) => p.id === projectId);
  if (!project) return;
  session.recents = restorableRecents(project.state.quickOpen?.recents);
  const { tabs, active } = restorableTabs(project.state.documents);
  if (tabs.length === 0) return;
  // Each tab's id in the documents store: a file's under its root (T-M5-02), a view's tab id as given.
  const idOf = (t: (typeof tabs)[number]): string =>
    t.view !== null ? t.path : fileDocId(t.path, t.root);
  session.restoring = true;
  const activeBefore = docs.getState().activeId;
  void Promise.all(
    tabs.map((t) =>
      // A view (Settings) has no file to check.
      t.view !== null
        ? Promise.resolve("ok" as const)
        : ipc.fsStat(projectId, t.path, ...rootArg(t.root ?? "project")).then(
            (stat) => (stat.kind === "file" ? "ok" : "gone"),
            (e: unknown) => {
              const kind = toIpcError(e).kind;
              if (kind === "NotFound" || kind === "NotADirectory") return "gone";
              // An AI workspace that cannot be used now (unconfirmed, missing, T-M5-02): its tabs are not reopened.
              if (kind === "Unavailable" && t.root === "aiWorkspace") return "refused";
              return kind === "OutsideRoot" || kind === "InvalidName" || kind === "Invalid"
                ? "refused"
                : "ok";
            },
          ),
    ),
  )
    .then((results) => {
      if (session.disposed) return; // closed meanwhile
      const chosen = docs.getState().activeId !== activeBefore ? docs.getState().activeId : null;
      const gone: string[] = [];
      // At most one preview tab, and never one replacing a file the user opened while the tabs were checked
      // (F-T-M4-10-01): only the last saved preview tab keeps the flag, and only if no tab is a preview yet.
      const userPreview = docs.getState().docs.some((d) => d.preview);
      let previewAt = -1;
      if (!userPreview)
        tabs.forEach((t, i) => {
          if (t.preview && results[i] === "ok") previewAt = i;
        });
      session.restoreOpening = true;
      try {
        tabs.forEach((t, i) => {
          if (results[i] === "ok" && t.view !== null) {
            // A restored Jira issue or pull request waits for a click ("Load pull request", D-098): a cloned
            // repository's project.json does not choose what remote content Kodare fetches and shows on open
            // (F-M11-S-03).
            if (t.view.startsWith("jira:") || t.view.startsWith("github:"))
              viewsOf(projectId).heldPages.add(`view:${t.view}`);
            docs.getState().openView(t.view, true);
          } else if (results[i] === "ok") {
            // A restored HTML page waits for "Run page" like every opened page (HtmlView, J1).
            docs.getState().open(t.path, {
              ...(t.mode ? { mode: t.mode } : {}),
              defer: true,
              ...(i === previewAt ? { preview: true } : {}),
              ...(t.root ? { root: t.root } : {}),
            });
            docs.getState().setScroll(idOf(t), t.scrollTop);
            if (t.tree) docs.getState().setTree(idOf(t), t.tree);
          } else if (results[i] === "gone") {
            gone.push(shownPath(t.path));
          }
        });
        const savedActive =
          active !== null && results[tabs.findIndex((t) => idOf(t) === active)] === "ok"
            ? active
            : null;
        // The first of these still open: activating a tab that is gone would leave the active one unread.
        const open = (id: string | null) =>
          id !== null && docs.getState().docs.some((d) => d.id === id);
        const target = [chosen, savedActive].find(open) ?? docs.getState().activeId;
        if (target !== null) docs.getState().activate(target); // reads it
      } finally {
        session.restoreOpening = false;
      }
      if (gone.length > 0) {
        const names = gone.length > 5 ? [...gone.slice(0, 5), `and ${gone.length - 5} more`] : gone;
        notify(`${project.name}: closed tabs of files that no longer exist: ${names.join(", ")}`);
      }
    })
    .finally(() => {
      session.restoring = false;
      if (!session.disposed) deps.done(session);
    });
}
