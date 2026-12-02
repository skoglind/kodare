// Per-project, per-tab view state kept outside the documents store (D-049, F-M4-A-03, T-M9-00): one registry for
// the editor states (undo, caret), the formatted JavaScript View (result, scroll, "As written"), the PDF view's zoom
// and position, the image view's zoom, the CSV delimiter chosen, the rendered HTML view's page token and whether a
// tab's page was run, and the restored remote views that wait for a click. Tabs are keyed by their editor key (the tab uid, stable through Save As and renames); held
// views by key (they are held before their tab exists). Closed tabs are pruned when the tab set changes, a closed
// project is forgotten as a whole.
import * as D from "../../state/documents";
import { forgetRemoteTitles } from "../../state/remoteTitles";
import type { EditorCache } from "./CodeView";
import type { Formatted } from "./format/useFormatted";

/**
 * The CodeView variants of one tab (F-M4-Q-04): the editor-cache key suffix and whether the text is the file's own
 * (editable, reports its scroll position to the tab). A conflict's disk version, a log's ANSI-free View and a
 * JavaScript file's formatted View are read-only and keep their own editor state.
 */
export const VIEW_VARIANTS = {
  text: { suffix: "", own: true },
  disk: { suffix: "\0disk", own: false },
  log: { suffix: "\0log", own: false },
  formatted: { suffix: "\0formatted", own: false },
} as const;
export type ViewVariant = keyof typeof VIEW_VARIANTS;

/** The editor-cache key of `doc`'s `variant`. */
export const variantKey = (doc: D.Doc, variant: ViewVariant): string =>
  D.editorKey(doc) + VIEW_VARIANTS[variant].suffix;

const SUFFIXES = Object.values(VIEW_VARIANTS)
  .map((v) => v.suffix)
  .filter((s) => s !== "");
/** The tab's editor key of an editor-cache key, and the variant suffix it carries ("" for the text itself). */
function splitKey(key: string): [base: string, suffix: string] {
  const suffix = SUFFIXES.find((s) => key.endsWith(s)) ?? "";
  return [key.slice(0, key.length - suffix.length), suffix];
}

/** A PDF tab's place: its zoom (null: fit width) and the page position (page index + fraction). */
export interface PdfPlace {
  zoom: number | null;
  at: number;
}

/** What one tab keeps beside its editor states. */
export interface TabView {
  formatted?: { source: string; state: Formatted };
  formattedScroll?: number;
  asWritten?: boolean;
  pdf?: PdfPlace;
  /** The image view's zoom (T-INV-67, DOC-24); unset: fit the panel. */
  imageZoom?: number;
  /** The CSV table's delimiter chosen for the tab (T-INV-67, DOC-22); unset: the one found in the file. */
  csvDelimiter?: string;
  /** An HTML tab whose page the user ran ("Run page", J1): the files' versions it ran with (HtmlView's `version`).
   * Pages never run on open; this tab's page does until the tab is closed (a reopened file is a new tab and waits
   * again) or one of those files changes on disk (RV-07: a new version waits for a new click). */
  pageRun?: string;
  /** The page ran, then a file of it changed on disk: the gate says so. */
  pageChanged?: boolean;
  /** The user chose to edit this tab's read-only file anyway (T-INV-04): asked once per tab. */
  editReadOnly?: boolean;
  /** The tab's Wrap switch (T-INV-61, DOC-04); unset: the file type's default (`wrapsByDefault`). */
  wrap?: boolean;
}

export interface ProjectViews {
  /** Editor states by editor-cache key (a tab's key plus its variant suffix). */
  readonly editors: EditorCache;
  /** Other view state by the tab's editor key. */
  readonly tabs: Map<string, TabView>;
  /** The project's page token for this session (asked once; null until asked or after a failure). */
  pageToken: Promise<string> | null;
  /** Restored remote views (Jira issues, pull requests) that wait for a click (F-M11-S-03), by key. HTML pages wait
   * for "Run page" on every open instead (`TabView.pageRun`, J1). */
  readonly heldPages: Set<string>;
  /** Remote documents (pull requests, Jira issues) by view key: the last result, the scroll position and the texts
   * typed but not published (T-INV-06, WA-15). Documents mounts only the active tab, so this outlives a tab switch;
   * the document shows the kept result at once and refreshes in the background. */
  readonly remote: Map<string, RemoteView>;
}

/** What one remote document keeps across tab switches. */
export interface RemoteView {
  result?: unknown;
  /** When `result` was read (ms since the epoch): "read 2 min ago" beside Refresh (T-INV-38, WA-23). */
  readAt?: number;
  scroll?: number;
  /** Unpublished texts by box (a thread id, "comment"). */
  readonly drafts: Map<string, string>;
}

const projects = new Map<string, ProjectViews>();

/** Project `projectId`'s view state (created on first use). */
export function viewsOf(projectId: string): ProjectViews {
  let views = projects.get(projectId);
  if (!views) {
    views = {
      editors: new Map(),
      tabs: new Map(),
      pageToken: null,
      heldPages: new Set(),
      remote: new Map(),
    };
    projects.set(projectId, views);
  }
  return views;
}

/** Tab `key`'s view state in project `projectId` (created on first use). */
export function tabView(projectId: string, key: string): TabView {
  const tabs = viewsOf(projectId).tabs;
  let view = tabs.get(key);
  if (!view) tabs.set(key, (view = {}));
  return view;
}

/**
 * Drops kept editor states of tabs that are gone, and a disk version's once its conflict is over (F-T-M4-04-15).
 * Also used by the Documents panel for its own cache when no host keeps one (tests).
 */
export function pruneEditors(cache: EditorCache, docs: readonly D.Doc[]): void {
  const keys = new Set(docs.map(D.editorKey));
  const inConflict = new Set(docs.filter((d) => d.sync.kind === "conflict").map(D.editorKey));
  for (const key of cache.keys()) {
    const [base, suffix] = splitKey(key);
    if (!keys.has(base) || (suffix === VIEW_VARIANTS.disk.suffix && !inConflict.has(base)))
      cache.delete(key);
  }
}

/** Forgets the view state of project `projectId`'s closed tabs (`docs`: the tabs still open). */
export function pruneViews(projectId: string, docs: readonly D.Doc[]): void {
  const views = projects.get(projectId);
  if (!views) return;
  pruneEditors(views.editors, docs);
  const keys = new Set(docs.map(D.editorKey));
  for (const key of views.tabs.keys()) if (!keys.has(key)) views.tabs.delete(key);
}

/** Forgets everything of a closed project (its page token is gone in the backend too). */
export function forgetViews(projectId: string): void {
  projects.delete(projectId);
  forgetRemoteTitles(projectId);
}

/** The project's trust was revoked (D-135): every HTML tab's "Run page" click is forgotten, so each page waits behind
 * its gate again. */
export function resetPageRuns(projectId: string): void {
  for (const view of projects.get(projectId)?.tabs.values() ?? []) {
    view.pageRun = undefined;
    view.pageChanged = false;
  }
}

/** Remote document `key`'s kept state in project `projectId` (created on first use). */
export function remoteView(projectId: string, key: string): RemoteView {
  const remote = viewsOf(projectId).remote;
  let view = remote.get(key);
  if (!view) remote.set(key, (view = { drafts: new Map() }));
  return view;
}
