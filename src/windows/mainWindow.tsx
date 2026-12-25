import { StrictMode, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { App } from "../App";
import { bootstrap } from "../bootstrap";
import { diagnosticsDialog, installErrorReporting } from "../diagnostics";
import { startHeartbeat } from "../heartbeat";
import { tauriIpc } from "../ipc/commands";
import { pickDirectory, toggleFullscreen } from "../ipc/window";
import { TerminalHost } from "../terminal/TerminalHost";
import { DocumentsHost } from "../ui/documents/DocumentsHost";
import { ExplorerHost } from "../ui/explorer/ExplorerHost";
import { WorkspaceHost } from "../widgets/WorkspaceHost";
import { CrashHost, WindowBoundary, type CrashServices } from "../ui/ErrorBoundary";
import { followFocus } from "../ui/startFocus";
import { logRenderError } from "./renderError";

/** The effect runs after React's commit; the timeout after the frame's paint. */
function FirstPaint({ painted }: { painted(): void }) {
  const latest = useRef(painted);
  latest.current = painted;
  useEffect(() => {
    requestAnimationFrame(() => setTimeout(() => latest.current(), 0));
  }, []);
  return null;
}

export function renderMain(container: HTMLElement) {
  const app = bootstrap(tauriIpc, { pickDirectory, toggleFullscreen });
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) =>
    app.store.getState().notify(text, "error", undefined, {
      label: "Copy diagnostics",
      run: () => diagnosticsDialog.setState({ open: true }),
    }),
  );
  followFocus(app.store, app.ready);
  // The backend takes the start-up time from the first beat, so it comes after the first paint.
  const beat = () => void startHeartbeat(tauriIpc);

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

/** StrictMode runs an effect twice in development. */
function once(fn: () => void): () => void {
  let done = false;
  return () => {
    if (!done) {
      done = true;
      fn();
    }
  };
}
