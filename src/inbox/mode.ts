// Which page this is (T-M7-06): the backend opens the Decision Inbox window on `index.html?mode=inbox` and the Tasks
// window on `index.html?mode=tasks` (T-TASK-e); every other load is the main window.

/** Whether the page's query string (`location.search`) is the Decision Inbox window's. */
export function isInboxPage(search: string): boolean {
  return new URLSearchParams(search).get("mode") === "inbox";
}

/** Whether the page's query string is the Documents window's (`index.html?mode=documents`, TASK-000090). */
export function isDocumentsPage(search: string): boolean {
  return new URLSearchParams(search).get("mode") === "documents";
}

/** Whether the page's query string is the Tasks window's (T-TASK-e). */
export function isTasksPage(search: string): boolean {
  return new URLSearchParams(search).get("mode") === "tasks";
}
