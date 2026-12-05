// The Documents window (TASK-000090, DEC-000042): the Documents panel's own tab row, New file, editor and views for
// the main window's active project, in a window of its own (for a second screen, a larger editor).
//
// The header names the project it shows (it follows the active project tab) and has the window's two options,
// "Always on top" and "Open at start". A tab's menu has "Move to panel": the tab goes back to the main window's
// Documents panel with its unsaved changes. Ctrl+N opens a new file here. Below the editor, its terminal pane
// (TASK-000100, DocumentsTerminal.tsx): the header's Terminal button or Ctrl+J shows or hides it.
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { visible } from "../widgets/git/visible";
import { DocumentsPanel } from "../ui/documents/DocumentsPanel";
import {
  matchDocumentsWindowShortcut,
  matchShortcut,
  shortcutLabel,
  shortcutStore,
} from "../ui/shortcuts";
import { CloseDialog } from "../ui/CloseDialog";
import { DocumentsTerminalArea, focusDocumentsTerminal } from "./DocumentsTerminal";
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
  const projects = useStore(win, (s) => s.projects);
  const terminalShown = useStore(win, (s) => s.terminal.visible);
  const [terminalZoomed, setTerminalZoomed] = useState(false);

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

  // The terminal pane (TASK-000100): in the capture phase, so the key works in the terminal and the editor too.
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (matchDocumentsWindowShortcut(e, bindings) !== "documentsTerminal") return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) toggleTerminal(win);
    };
    window.addEventListener("keydown", on, true);
    return () => window.removeEventListener("keydown", on, true);
  }, [win, bindings]);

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
          {project && link.kind === "live" && (
            <button
              type="button"
              className="inbox__menu-button documents-window__terminal-toggle"
              aria-pressed={terminalShown}
              title={terminalToggleTitle(
                terminalShown,
                shortcutLabel("documentsTerminal", bindings),
              )}
              onClick={() => toggleTerminal(win)}
            >
              Terminal
            </button>
          )}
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
      <main className="documents-window__body">
        <div className="documents-window__docs" hidden={terminalShown && terminalZoomed}>
          {body}
        </div>
        {project && link.kind === "live" && (
          <DocumentsTerminalArea
            app={app}
            project={project}
            projects={projects}
            zoomed={terminalShown && terminalZoomed}
            setZoomed={setTerminalZoomed}
          />
        )}
      </main>
      {/* Closing while a command runs in its terminal (TASK-000117): the main window's question. */}
      <CloseDialog flow={app.closeQuestion} />
    </div>
  );
}

/**
 * Shows or hides the terminal pane: shown, it gets the typing focus once it is laid out; hidden while it has the focus,
 * the focus goes back to the page.
 */
function toggleTerminal(win: App["window"]) {
  const shown = win.getState().terminal.visible;
  if (shown && document.activeElement?.closest("[data-testid='documents-terminal']"))
    (document.activeElement as HTMLElement).blur();
  win.getState().setTerminal({ visible: !shown });
  if (!shown) setTimeout(() => focusDocumentsTerminal(), 0);
}

/** The Terminal button's tooltip, with the keys in force. */
export function terminalToggleTitle(shown: boolean, keys: string): string {
  const what = shown ? "Hide the terminal" : "Show a terminal in the document's folder";
  return keys ? `${what} (${keys})` : what;
}
