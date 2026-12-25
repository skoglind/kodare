// Each window's composition root is its own chunk, so no window parses another's code. The
// stylesheets stay here, in their order: xterm's first, so Kodare's rules win.
import "@xterm/xterm/css/xterm.css";
import "./styles/theme.css";
import "./styles/base.css";
import "./styles/controls.css";
import "./styles/shell.css";
import "./styles/notices.css";
import "./styles/terminal.css";
import "./styles/explorer.css";
import "./styles/decision.css";
import "./styles/documents.css";
import "./styles/dialogs.css";
import "./styles/crash.css";
import "./styles/diff.css";
import "./styles/widgets.css";
import "./styles/statusbar.css";
import "./styles/git.css";
import "./styles/jira.css";
import "./styles/github.css";
import "./styles/claude.css";
import "./styles/settings.css";
import "./styles/pictures.css";
import "./styles/inbox.css";
import "./styles/tasks.css";
import "./styles/current-row.css";
import { installContextMenuGuard, installDropGuard } from "./dropGuard";
import { tauriIpc } from "./ipc/commands";
import { isDocumentsPage, isInboxPage, isTasksPage } from "./windows/mode";
import { IS_LINUX } from "./state/platform";
import { followAppearance } from "./ui/appearance";
import { speakLiveRegions } from "./ui/liveSpeech";
import { followUser } from "./windows/userHere";

const container = document.getElementById("root");
if (!container) throw new Error("#root element missing from index.html");

// The backend's initialization script set the theme before this ran.
void followAppearance(tauriIpc);
followUser(window, tauriIpc.userHere);
installDropGuard(window);
installContextMenuGuard(window);
if (IS_LINUX) speakLiveRegions(document);

const search = window.location.search;
const shown = isInboxPage(search)
  ? import("./windows/inboxWindow").then((m) => m.renderInbox(container))
  : isTasksPage(search)
    ? import("./windows/tasksWindow").then((m) => m.renderTasksWindow(container))
    : isDocumentsPage(search)
      ? import("./windows/documentsWindow").then((m) => m.renderDocumentsWindow(container))
      : import("./windows/mainWindow").then((m) => m.renderMain(container));
// A chunk that cannot load (a broken install) says so instead of a blank window.
shown.catch((e: unknown) => {
  const message = `Kodare could not start this window: ${e instanceof Error ? e.message : String(e)}`;
  void tauriIpc.diagnosticsLog(message).catch(() => undefined);
  const p = document.createElement("p");
  p.className = "crash-window";
  p.textContent = message;
  container.replaceChildren(p);
});
