// Kept outside the documents store, by the tab's editor key (stable through Save As and renames).
import * as D from "./documents";
import { forgetRemoteTitles } from "./remoteTitles";
import type { DiffScope } from "../ipc/types";
import { forgetFormTexts } from "./formTexts";
import { forgetKept } from "./keptView";
import type { EditorCache } from "../ui/documents/CodeView";
import type { EditorPlace } from "./editorPlace";

/**
 * The editor-cache key suffix, and whether the text is the file's own. A log's ANSI-free View is
 * read-only and keeps its own editor state.
 */
export const VIEW_VARIANTS = {
  text: { suffix: "", own: true },
  log: { suffix: "\0log", own: false },
} as const;
export type ViewVariant = keyof typeof VIEW_VARIANTS;

export const variantKey = (doc: D.Doc, variant: ViewVariant): string =>
  D.editorKey(doc) + VIEW_VARIANTS[variant].suffix;

const SUFFIXES = Object.values(VIEW_VARIANTS)
  .map((v) => v.suffix)
  .filter((s) => s !== "");
function baseKey(key: string): string {
  const suffix = SUFFIXES.find((s) => key.endsWith(s)) ?? "";
  return key.slice(0, key.length - suffix.length);
}

/** Of images and PDFs. */
export const ZOOM_MIN = 0.25;
export const ZOOM_MAX = 6;

/** `zoom` null: fit width; the position is page index + fraction. */
export interface PdfPlace {
  zoom: number | null;
  at: number;
}

export interface TabView {
  pdf?: PdfPlace;
  /** Unset: fit the panel. */
  imageZoom?: number;
  /** Unset: the one found in the file. */
  csvDelimiter?: string;
  /**
   * The files' versions the page ran with: a file changed on disk waits for a new "Run page" click,
   * and so does a reopened tab.
   */
  pageRun?: string;
  pageChanged?: boolean;
  /** Asked once per tab. */
  editReadOnly?: boolean;
  /** Unset: the file type's default (`wrapsByDefault`). */
  wrap?: boolean;
  /** From an earlier session, until the editor has its own. */
  place?: EditorPlace;
  /** Of the diff. */
  scope?: DiffScope;
  /** px; a view's or a diff's (files keep a line in the documents store). */
  scroll?: number;
}

interface ProjectViews {
  readonly editors: EditorCache;
  readonly tabs: Map<string, TabView>;
  /** Asked once; null until asked or after a failure. */
  pageToken: Promise<string> | null;
  /** Restored remote views that wait for a click. */
  readonly heldPages: Set<string>;
  /**
   * Documents mounts only the active tab, so the last result and the scroll position live here.
   */
  readonly remote: Map<string, RemoteView>;
}

export interface RemoteView {
  readonly projectId: string;
  readonly key: string;
  result?: unknown;
  /** ms since the epoch */
  readAt?: number;
  scroll?: number;
  /** By box (a thread id, "comment"). A box mounted anew sees a publish started by an unmounted one. */
  readonly sends: Map<string, SendState>;
  readonly listeners: Set<() => void>;
  /**
   * A refresh asked by an unmounted view (a publish finishing after a tab switch) reaches the one
   * mounted now.
   */
  readonly refreshers: Set<() => void>;
}

/** An unknown result is never posted again blind. */
export interface SendState {
  sending: boolean;
  status: { kind: "done" | "failed" | "unknown"; message: string } | null;
  uncertain: boolean;
}

const projects = new Map<string, ProjectViews>();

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

export function tabView(projectId: string, key: string): TabView {
  const tabs = viewsOf(projectId).tabs;
  let view = tabs.get(key);
  if (!view) tabs.set(key, (view = {}));
  return view;
}

export function pruneEditors(cache: EditorCache, docs: readonly D.Doc[]): void {
  const keys = new Set(docs.map(D.editorKey));
  for (const key of cache.keys()) if (!keys.has(baseKey(key))) cache.delete(key);
}

export function pruneViews(projectId: string, docs: readonly D.Doc[]): void {
  const views = projects.get(projectId);
  if (!views) return;
  pruneEditors(views.editors, docs);
  const keys = new Set(docs.map(D.editorKey));
  for (const key of views.tabs.keys()) if (!keys.has(key)) views.tabs.delete(key);
}

/** Its page token is gone in the backend too. */
export function forgetViews(projectId: string): void {
  projects.delete(projectId);
  forgetKept(projectId);
  forgetFormTexts(projectId);
  forgetRemoteTitles(projectId);
}

/** The project's trust was revoked: each page waits behind its gate again. */
export function resetPageRuns(projectId: string): void {
  for (const view of projects.get(projectId)?.tabs.values() ?? []) {
    view.pageRun = undefined;
    view.pageChanged = false;
  }
}

export function remoteView(projectId: string, key: string): RemoteView {
  const remote = viewsOf(projectId).remote;
  let view = remote.get(key);
  if (!view)
    remote.set(
      key,
      (view = { projectId, key, sends: new Map(), listeners: new Set(), refreshers: new Set() }),
    );
  return view;
}
