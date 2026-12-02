// The Decision Inbox window (T-M7-06): its own composition root, only the decision commands its capability grants;
// loaded by main.tsx as its own chunk (T-INV-71, STAB-21).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installErrorReporting } from "../diagnostics";
import { tauriIpc } from "../ipc/commands";
import { bootstrapInbox } from "../inbox/bootstrapInbox";
import { InboxApp } from "../inbox/InboxApp";
import { CrashHost, ErrorBoundary, type CrashServices } from "../ui/ErrorBoundary";
import { logRenderError } from "./renderError";

export function renderInbox(container: HTMLElement) {
  const inbox = bootstrapInbox(tauriIpc);
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) => console.error(text));
  document.title = "Decisions — Kodare";
  // A render exception shows a card instead of a blank window (T-INV-08); this window cannot gather the report.
  const crash: CrashServices = { log: logRenderError };
  createRoot(container).render(
    <StrictMode>
      <CrashHost.Provider value={crash}>
        <ErrorBoundary area="The Decision Inbox" className="crash-window">
          <InboxApp
            inbox={inbox.inbox}
            decisions={inbox.decisions}
            answering={inbox.answering}
            auto={inbox.auto}
          />
        </ErrorBoundary>
      </CrashHost.Provider>
    </StrictMode>,
  );
}
