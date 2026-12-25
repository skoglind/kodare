import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installErrorReporting } from "../diagnostics";
import { tauriIpc } from "../ipc/commands";
import { bootstrapInbox, InboxApp } from "../features/decisions";
import { CrashHost, ErrorBoundary, type CrashServices } from "../ui/ErrorBoundary";
import { logRenderError } from "./renderError";

export function renderInbox(container: HTMLElement) {
  const inbox = bootstrapInbox(tauriIpc);
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) => console.error(text));
  document.title = "Decision Inbox — Kodare";
  const crash: CrashServices = { log: logRenderError };
  createRoot(container).render(
    <StrictMode>
      <CrashHost.Provider value={crash}>
        <ErrorBoundary area="The Decision Inbox" className="crash-window">
          <InboxApp
            inbox={inbox.inbox}
            decisions={inbox.decisions}
            answering={inbox.answering}
            copy={inbox.copy}
          />
        </ErrorBoundary>
      </CrashHost.Provider>
    </StrictMode>,
  );
}
