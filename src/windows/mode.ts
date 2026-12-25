export function isInboxPage(search: string): boolean {
  return new URLSearchParams(search).get("mode") === "inbox";
}

export function isDocumentsPage(search: string): boolean {
  return new URLSearchParams(search).get("mode") === "documents";
}

export function isTasksPage(search: string): boolean {
  return new URLSearchParams(search).get("mode") === "tasks";
}
