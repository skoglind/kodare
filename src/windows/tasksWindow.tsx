import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installErrorReporting } from "../diagnostics";
import { tauriIpc } from "../ipc/commands";
import { bootstrapTasksWindow, TasksWindowApp } from "../features/tasks";
import { CrashHost, ErrorBoundary, type CrashServices } from "../ui/ErrorBoundary";
import { logRenderError } from "./renderError";

export function renderTasksWindow(container: HTMLElement) {
  const app = bootstrapTasksWindow(tauriIpc);
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) => console.error(text));
  document.title = "Tasks — Kodare";
  const crash: CrashServices = { log: logRenderError };
  createRoot(container).render(
    <StrictMode>
      <CrashHost.Provider value={crash}>
        <ErrorBoundary area="The Tasks window" className="crash-window">
          <TasksWindowApp window={app.window} tasks={app.tasks} copy={app.copy} />
        </ErrorBoundary>
      </CrashHost.Provider>
    </StrictMode>,
  );
}
