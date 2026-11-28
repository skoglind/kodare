// The Decision Inbox window's state in app.json as the backend sends it by default (T-M7-06): for AppState fixtures.
import type { InboxWindowState } from "../ipc/types";

export const INBOX_WINDOW_DEFAULT: InboxWindowState = {
  width: 1100,
  height: 720,
  x: null,
  y: null,
  monitor: null,
  maximized: false,
  open: false,
  reopen: false,
  alwaysOnTop: false,
};
