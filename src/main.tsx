// The page's entry (T-INV-71, STAB-21): the styles, the theme and the guards every window shares, then the window's
// own composition root as its own chunk, so the Decision Inbox and the Tasks window never parse the main window's
// terminals and editors, nor the main window theirs. The stylesheets stay here, in their order (xterm's first, so
// Kodare's rules win).
import "@xterm/xterm/css/xterm.css";
import "./styles/theme.css";
import "./styles/base.css";
import "./styles/shell.css";
import "./styles/inbox.css";
import "./styles/tasks.css";
import { installContextMenuGuard, installDropGuard } from "./dropGuard";
import { tauriIpc } from "./ipc/commands";
import { isDocumentsPage, isInboxPage, isTasksPage } from "./inbox/mode";
import { followAppearance } from "./ui/appearance";

const container = document.getElementById("root");
if (!container) throw new Error("#root element missing from index.html");

// The light/dark theme (T-THEME-c): the backend's initialization script set it before this ran; follow it from here.
void followAppearance(tauriIpc);
// A dropped link must never navigate the window (F-T-M4-12-01).
installDropGuard(window);
// No WebKit menu (Reload, …) outside text (F14-01).
installContextMenuGuard(window);

const search = window.location.search;
const shown = isInboxPage(search)
  ? import("./windows/inboxWindow").then((m) => m.renderInbox(container))
  : isTasksPage(search)
    ? import("./windows/tasksWindow").then((m) => m.renderTasksWindow(container))
    : isDocumentsPage(search)
      ? import("./windows/documentsWindow").then((m) => m.renderDocumentsWindow(container))
      : import("./windows/mainWindow").then((m) => m.renderMain(container));
// A chunk that cannot load (a broken install) says so instead of a blank window, and is logged (T-INV-08).
shown.catch((e: unknown) => {
  const message = `Kodare could not start this window: ${e instanceof Error ? e.message : String(e)}`;
  void tauriIpc.diagnosticsLog(message).catch(() => undefined);
  const p = document.createElement("p");
  p.className = "crash-window";
  p.textContent = message;
  container.replaceChildren(p);
});
