import { WorkspaceHost } from "./widgets/WorkspaceHost";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xterm/xterm/css/xterm.css";
import "./styles/theme.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/inbox.css";
import { App } from "./App";
import { bootstrap } from "./bootstrap";
import { installErrorReporting } from "./diagnostics";
import { installContextMenuGuard, installDropGuard } from "./dropGuard";
import { startHeartbeat } from "./heartbeat";
import { tauriIpc } from "./ipc/commands";
import { pickDirectory, toggleFullscreen } from "./ipc/window";
import { TerminalHost } from "./terminal/TerminalHost";
import { DocumentsHost } from "./ui/documents/DocumentsHost";
import { ExplorerHost } from "./ui/explorer/ExplorerHost";
import { bootstrapInbox } from "./inbox/bootstrapInbox";
import { InboxApp } from "./inbox/InboxApp";
import { isInboxPage } from "./inbox/mode";

const container = document.getElementById("root");
if (!container) throw new Error("#root element missing from index.html");

// A dropped link must never navigate the window (F-T-M4-12-01).
installDropGuard(window);
// No WebKit menu (Reload, …) outside text (F14-01).
installContextMenuGuard(window);

if (isInboxPage(window.location.search)) renderInbox(container);
else renderMain(container);

/** The Decision Inbox window (T-M7-06): its own composition root, only the decision commands its capability grants. */
function renderInbox(container: HTMLElement) {
  const inbox = bootstrapInbox(tauriIpc);
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) => console.error(text));
  document.title = "Decisions — Kodare";
  createRoot(container).render(
    <StrictMode>
      <InboxApp
        inbox={inbox.inbox}
        decisions={inbox.decisions}
        answering={inbox.answering}
        auto={inbox.auto}
      />
    </StrictMode>,
  );
}

function renderMain(container: HTMLElement) {
  // All stores, services and start-up side effects are created in src/bootstrap.ts (tested there).
  const app = bootstrap(tauriIpc, { pickDirectory, toggleFullscreen });
  // Unhandled errors go to the local diagnostics log, with a notice (REQ-DIAG-01).
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) =>
    app.store.getState().notify(text),
  );
  // The backend forces a held close only after these stop (J2): extra ✕ presses never close a page that responds.
  startHeartbeat(tauriIpc);

  createRoot(container).render(
    <StrictMode>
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
    </StrictMode>,
  );
}
