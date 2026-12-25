import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installErrorReporting } from "../diagnostics";
import { tauriIpc } from "../ipc/commands";
import { bootstrapDocumentsWindow } from "../documentsWindow/bootstrapDocumentsWindow";
import { DocumentsWindowApp } from "../documentsWindow/DocumentsWindowApp";
import { CrashHost, ErrorBoundary, type CrashServices } from "../ui/ErrorBoundary";
import { logRenderError } from "./renderError";

export function renderDocumentsWindow(container: HTMLElement) {
  const app = bootstrapDocumentsWindow(tauriIpc);
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) => console.error(text));
  document.title = "Documents — Kodare";
  const crash: CrashServices = { log: logRenderError };
  createRoot(container).render(
    <StrictMode>
      <CrashHost.Provider value={crash}>
        <ErrorBoundary area="The Documents window" className="crash-window">
          <DocumentsWindowApp app={app} />
        </ErrorBoundary>
      </CrashHost.Provider>
    </StrictMode>,
  );
}
