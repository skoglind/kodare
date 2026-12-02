// The Documents window (TASK-000090, DEC-000042): the Documents panel's own tab row, New file, editor and views for
// the main window's active project, in a window of its own (for a second screen, a larger editor).
//
// The header names the project it shows (it follows the active project tab) and has the window's two options,
// "Always on top" and "Open at start". A tab's menu has "Move to panel": the tab goes back to the main window's
// Documents panel with its unsaved changes. Ctrl+N opens a new file here.
import { useEffect } from "react";
import { useStore } from "zustand";
import { visible } from "../widgets/git/visible";
import { DocumentsPanel } from "../ui/documents/DocumentsPanel";
import { matchShortcut, shortcutStore } from "../ui/shortcuts";
import type { DocumentsWindowApp as App } from "./bootstrapDocumentsWindow";
import { currentProject } from "./windowState";

export interface DocumentsWindowAppProps {
  app: App;
}

export function DocumentsWindowApp({ app }: DocumentsWindowAppProps) {
  const win = app.window;
  const link = useStore(win, (s) => s.link);
  const project = useStore(win, currentProject);
  const asking = useStore(win, (s) => s.asking);
  const alwaysOnTop = useStore(win, (s) => s.alwaysOnTop);
  const reopenAtStart = useStore(win, (s) => s.reopenAtStart);
  const optionsError = useStore(win, (s) => s.optionsError);
  const notice = useStore(win, (s) => s.notice);
  const bindings = useStore(shortcutStore, (s) => s.bindings);

  // The title follows the shown project (the backend sets the native title; this is the page's own).
  useEffect(() => {
    document.title = project ? `Documents — ${project.name} — Kodare` : "Documents — Kodare";
  }, [project]);

  useEffect(() => {
    if (notice === null) return;
    const timer = setTimeout(() => win.getState().notify(null), 8000);
    return () => clearTimeout(timer);
  }, [notice, win]);

  // New file (Ctrl+N by default) wherever the focus is, as in the main window.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || matchShortcut(e, bindings) !== "newDocument") return;
      const id = win.getState().current;
      if (id === null) return;
      e.preventDefault();
      app.storeFor(id).getState().newUntitled();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [app, win, bindings]);

  let body;
  if (link.kind === "failed")
    body = (
      <div className="board__note" role="alert">
        <p>This window lost its connection to Kodare ({visible(link.message)}).</p>
        <p>Close it and open it again from the Documents panel.</p>
      </div>
    );
  else if (link.kind === "connecting")
    body = (
      <div className="board__note" role="status">
        <p>Connecting to Kodare…</p>
      </div>
    );
  else if (project === null)
    body = (
      <div className="board__note" role="status">
        <p className="board__note-title">No project open</p>
        <p>Open a project in Kodare&apos;s main window; this window then shows its documents.</p>
      </div>
    );
  else
    body = (
      <DocumentsPanel
        key={project.id}
        projectId={project.id}
        store={app.storeFor(project.id)}
        services={app.services}
        place="window"
      />
    );

  const message =
    optionsError !== null
      ? `Could not change the window option: ${visible(optionsError)}`
      : asking !== null
        ? "Save or discard the unsaved documents of this project to close the window."
        : notice;
  return (
    <div className="inbox documents-window">
      <header className="inbox__bar">
        <div className="inbox__where">
          <h1 className="inbox__title">Documents</h1>
          {project && (
            <span
              className="inbox__waiting"
              title={visible(project.root)}
              data-testid="documents-window-project"
            >
              {visible(project.name)}
            </span>
          )}
        </div>
        <div className="inbox__options" role="group" aria-label="Window options">
          <label className="inbox__option" title="Keep this window above other windows">
            <input
              type="checkbox"
              checked={alwaysOnTop}
              onChange={(e) => void win.getState().setOptions({ alwaysOnTop: e.target.checked })}
            />
            Always on top
          </label>
          <label
            className="inbox__option"
            title="Open this window again when Kodare starts, if it was open when Kodare closed"
          >
            <input
              type="checkbox"
              checked={reopenAtStart}
              onChange={(e) => void win.getState().setOptions({ reopenAtStart: e.target.checked })}
            />
            Open at start
          </label>
        </div>
      </header>
      {message !== null && (
        <p className="inbox__notice selectable" role="alert">
          {visible(message)}
        </p>
      )}
      <main className="documents-window__body">{body}</main>
    </div>
  );
}
