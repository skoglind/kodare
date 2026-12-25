export interface WindowState {
  width: number;
  height: number;
  maximized: boolean;
  fullscreen: boolean;
  /** In physical pixels, on `monitor`. */
  x: number | null;
  y: number | null;
  monitor: string | null;
}

/** `$XDG_CONFIG_HOME/kodare/app.json`. */
export interface AppState {
  version: number;
  /** In tab order. */
  projects: string[];
  active: number | null;
  window: WindowState;
  /** Newest first, at most 10. */
  recent: string[];
  inbox: WindowPlace;
  tasksWindow: WindowPlace;
  documentsWindow: WindowPlace;
  /** Finished or skipped; true in a file of an earlier Kodare. */
  guideSeen: boolean;
}

/** The backend tracks it. */
export interface WindowPlace {
  width: number;
  height: number;
  /** Outer position in physical pixels, when the window system reports one. */
  x: number | null;
  y: number | null;
  monitor: string | null;
  maximized: boolean;
  open: boolean;
  alwaysOnTop: boolean;
}

/** The backend tracks the window geometry itself. */
export interface AppSession {
  /** In tab order. */
  projects: string[];
  active: number | null;
  /** Newest first, at most 10. */
  recent: string[];
}

export interface AppStateLoaded {
  state: AppState;
  notices: string[];
  /** As `HOME` names it and, when different, its canonical path; empty without a usable `HOME`. */
  homes: string[];
}

/**
 * `sessionEnd`: logout, shutdown or a signal. Nothing is asked or typed into Claude Code; state is flushed and the
 * backend closes after a deadline.
 */
export type CloseReason = "user" | "sessionEnd";

/**
 * `unclean`: it never reached its exit (a crash, a kill, a power loss). `sessionEnd`: closed with `lostUnsaved`
 * unsaved documents that were not kept as drafts.
 */
export interface PreviousRun {
  end: "unclean" | "sessionEnd";
  /** In ms since the epoch (0: not known). */
  startedMs: number;
  /** "" when not known. */
  version: string;
  lostUnsaved: number;
}

/** The main window's web process ended and the page was reloaded in this run. */
export interface PageEnd {
  /** WebKit's: "crashed", "exceeded-memory-limit", "terminated-by-api" or "unknown". */
  reason: string;
}

export interface RunStatus {
  previous: PreviousRun | null;
  pageEnd: PageEnd | null;
}
