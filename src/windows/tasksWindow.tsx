// The Tasks window (T-TASK-e): its own composition root, only the task commands its capability grants; loaded by
// main.tsx as its own chunk (T-INV-71, STAB-21).
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installErrorReporting } from "../diagnostics";
import { tauriIpc } from "../ipc/commands";
import { bootstrapTasksWindow } from "../tasksWindow/bootstrapTasksWindow";
import { TasksWindowApp } from "../tasksWindow/TasksWindowApp";
import { CrashHost, ErrorBoundary, type CrashServices } from "../ui/ErrorBoundary";
import { logRenderError } from "./renderError";

export function renderTasksWindow(container: HTMLElement) {
  const app = bootstrapTasksWindow(tauriIpc);
  installErrorReporting(window, tauriIpc.diagnosticsLog, (text) => console.error(text));
  document.title = "Tasks — Kodare";
  // A render exception shows a card instead of a blank window (T-INV-08); this window cannot gather the report.
  const crash: CrashServices = { log: logRenderError };
  createRoot(container).render(
    <StrictMode>
      <CrashHost.Provider value={crash}>
        <ErrorBoundary area="The Tasks window" className="crash-window">
          <TasksWindowApp window={app.window} tasks={app.tasks} />
        </ErrorBoundary>
      </CrashHost.Provider>
    </StrictMode>,
  );
}
