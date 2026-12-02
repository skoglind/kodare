// The main window's composition root (loaded by main.tsx as its own chunk, T-INV-71, STAB-21): the stores and services
// from bootstrap.ts, the error reporting, the heartbeat and the React tree.
import { StrictMode, useEffect } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../App";
import { bootstrap } from "../bootstrap";
import { installErrorReporting } from "../diagnostics";
import { startHeartbeat } from "../heartbeat";
import { tauriIpc } from "../ipc/commands";
import { pickDirectory, toggleFullscreen } from "../ipc/window";
import { TerminalHost } from "../terminal/TerminalHost";
import { DocumentsHost } from "../ui/documents/DocumentsHost";
import { ExplorerHost } from "../ui/explorer/ExplorerHost";
import { WorkspaceHost } from "../widgets/WorkspaceHost";
import { CrashHost, WindowBoundary, type CrashServices } from "../ui/ErrorBoundary";
import { logRenderError } from "./renderError";

/** Calls `painted` once, after the first frame with the tree on screen (the effect runs after React's commit; the
 * timeout after the frame's paint). */
function FirstPaint({ painted }: { painted(): void }) {
  useEffect(() => {
    requestAnimationFrame(() => setTimeout(painted, 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}

export function renderMain(container: HTMLElement) {
  // All stores, services and start-up side effects are created in src/bootstrap.ts (tested there).
  const app = bootstrap(tauriIpc, { pickDirectory, toggleFullscreen });
  // Unhandled errors go to the local diagnostics log, with a notice (REQ-DIAG-01).
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) =>
    app.store.getState().notify(text, "error"),
  );
  // The backend forces a held close only after these stop (J2): extra ✕ presses never close a page that responds.
  // The first beat comes after the first paint: the backend takes the start-up time from it (T-INV-71, STAB-21).
  const beat = () => void startHeartbeat(tauriIpc);

  // Error boundaries (T-INV-08, STAB-01): the panels, views, statusbar and widgets have their own; the window's one
  // catches the rest.
  const crash: CrashServices = { log: logRenderError, diagnostics: app.services.diagnostics };
  createRoot(container).render(
    <StrictMode>
      <FirstPaint painted={once(beat)} />
      <CrashHost.Provider value={crash}>
        <WindowBoundary closeFlow={app.closeFlow.store}>
          <TerminalHost.Provider value={app.renderTerminal}>
            <ExplorerHost.Provider value={app.explorer}>
              <DocumentsHost.Provider value={app.documents}>
                <WorkspaceHost.Provider value={app.workspace}>
                  <App
                    store={app.store}
                    services={app.services}
                    activity={app.activity}
                    closeFlow={app.closeFlow.store}
                  />
                </WorkspaceHost.Provider>
              </DocumentsHost.Provider>
            </ExplorerHost.Provider>
          </TerminalHost.Provider>
        </WindowBoundary>
      </CrashHost.Provider>
    </StrictMode>,
  );
}

/** `fn` the first time only (StrictMode runs an effect twice in development). */
function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (!done) {
      done = true;
      fn();
    }
  };
}
