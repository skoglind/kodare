// Which page this is (T-M7-06): the backend opens the Decision Inbox window on `index.html?mode=inbox`; every other
// load is the main window.

/** Whether the page's query string (`location.search`) is the Decision Inbox window's. */
export function isInboxPage(search: string): boolean {
  return new URLSearchParams(search).get("mode") === "inbox";
}
