// Pure transitions over one project's open tabs. Ids that are no project file start with NUL and a
// non-hex letter, which no wire path can, so they never collide.
import type { Baseline, FileContent, RootKind } from "../ipc/types";
import { isWithin, movedPath, shownBaseName, shownName } from "./wirePath";
import { formatView, parseView, viewHas, viewTitleOf, type ViewId } from "./viewKinds";
export { validRepo, validIssueKey } from "./viewKinds";
import { treeFormatOf } from "./fileTypes";

export type DocMode = string;

export type DocLoad =
  | { status: "loading" }
  | { status: "loaded"; content: FileContent }
  | { status: "error"; message: string };

/** Null for an untitled document, a view, or a file not loaded as text. */
export const baselineOf = (d: Doc): Baseline | null =>
  d.kind === "file" && d.load.status === "loaded" && d.load.content.kind === "text"
    ? d.load.content.baseline
    : null;

export interface Doc {
  id: string;
  /** Kept through Save As, renames and re-reads: editor states and saves follow it. */
  uid: number;
  kind: "file" | "untitled" | "view";
  /** Wire path relative to `root`; null for an untitled document. */
  path: string | null;
  root: RootKind;
  title: string;
  mode: DocMode;
  scrollTop: number;
  load: DocLoad;
  /** A read for an earlier opening of this path is ignored. */
  loadToken: number;
  /** Null while unchanged since the last load or save. */
  text: string | null;
  /** Consumed by the view. */
  goto: GoTo | null;
  /** Consumed by the Markdown preview. */
  anchor?: string | null;
  sync: SyncState;
  /** Replaced by the next file opened as a preview; at most one per project. */
  preview: boolean;
  /** Null until the tree is used. */
  tree: TreeState | null;
  /** Not kept across restarts. */
  compare?: boolean;
  saveError?: string;
}

/** `all` is the base, the ids in `flip` differ from it; `top` is the first visible row. */
export interface TreeState {
  all: boolean;
  flip: string[];
  top: number;
}

/**
 * `reloaded`: replaced from disk a moment ago. `conflict`: changed on disk under unsaved edits,
 * `disk` what the file holds now. `deleted`: Save recreates it.
 */
export type SyncState =
  | { kind: "synced" }
  | { kind: "reloaded" }
  | { kind: "conflict"; disk: FileContent }
  | { kind: "deleted" };

export const SYNCED: SyncState = { kind: "synced" };

export interface GoTo {
  /** 1-based. */
  line: number;
  /** `[start, end)` in UTF-16 units within the line. */
  range?: [number, number];
}

export interface DocumentsModel {
  docs: readonly Doc[];
  activeId: string | null;
}

export const EMPTY_DOCUMENTS: DocumentsModel = { docs: [], activeId: null };

const UNTITLED = "Untitled-";
const UNTITLED_ID = "\0untitled:";
/** `i` is not a hex digit. */
const AIWS_ID = "\0aiws:";

/** A project file's id is its wire path. */
export const fileDocId = (path: string, root: RootKind = "project"): string =>
  root === "project" ? path : `${AIWS_ID}${path}`;

export const isFileAt = (d: Doc, path: string, root: RootKind = "project"): boolean =>
  d.kind === "file" && d.path === path && d.root === root;

export const isDirty = (d: Doc): boolean => d.text !== null;

/** Also a file deleted on disk whose tab holds the only copy. */
export const holdsUnsaved = (d: Doc): boolean =>
  isDirty(d) || (d.sync.kind === "deleted" && isEditableText(d));

export const isEditableText = (d: Doc): boolean =>
  d.load.status === "loaded" && d.load.content.kind === "text" && d.load.content.editable;

/**
 * For the DOM: everything but a project file starts with "/", which no wire path does, so a project
 * file literally named `untitled:1` never shares an id with another tab.
 */
export const domId = (d: Doc): string =>
  d.kind === "untitled"
    ? `/untitled/${d.id.slice(UNTITLED_ID.length)}`
    : d.kind === "view"
      ? `/view/${viewOf(d)}`
      : d.root !== "project"
        ? `/aiws/${d.id.slice(AIWS_ID.length)}`
        : d.id;

/** Unique for the app's life. */
let nextUid = 1;

export const editorKey = (d: Doc): string => `u${d.uid}`;

/**
 * An edit, a scroll or a load changes none of these, so the work that follows the tab set is
 * skipped on keystrokes.
 */
export function sameTabSet(a: readonly Doc[], b: readonly Doc[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((d, i) => {
    const e = b[i]!;
    return d.uid === e.uid && d.kind === e.kind && d.path === e.path && d.root === e.root;
  });
}

export function currentText(d: Doc): string {
  if (d.text !== null) return d.text;
  return d.load.status === "loaded" && d.load.content.kind === "text" ? d.load.content.text : "";
}

const isHtml = (name: string): boolean => /\.html?$/i.test(name);

const isCsv = (name: string): boolean => /\.(csv|tsv|tab)$/i.test(name);

export function isSettingsFile(name: string): boolean {
  const n = name.toLowerCase();
  return (
    n === ".env" ||
    n.startsWith(".env.") ||
    n.endsWith(".env") ||
    n === ".editorconfig" ||
    /\.(properties|ini|conf|cfg)$/.test(n)
  );
}

export const isSvg = (name: string): boolean => /\.svg$/i.test(name);

export function defaultMode(path: string): DocMode {
  // By the shown name: a non-UTF-8 name's wire path is hex.
  return modesOfName(shownBaseName(path))[0]!;
}

/** The default first. A type with a view of its own has no text View. */
export function modesOfName(name: string): DocMode[] {
  if (/\.(md|markdown)$/i.test(name)) return ["preview", "edit", "diff"];
  if (isHtml(name)) return ["rendered", "edit", "diff"];
  if (isSvg(name)) return ["image", "edit", "diff"];
  if (isImageName(name)) return ["image"];
  if (isCsv(name)) return ["table", "edit", "diff"];
  if (isSettingsFile(name)) return ["settings", "edit", "diff"];
  if (treeFormatOf(name) !== null) return ["tree", "edit", "diff"];
  return ["view", "edit", "diff"];
}

export const modesOfDoc = (d: Pick<Doc, "kind" | "title">): DocMode[] =>
  d.kind === "untitled" ? ["edit"] : modesOfName(d.title);

/** Null when there is nothing to switch to. */
export function toggledMode(d: Doc): DocMode | null {
  if (d.kind !== "file") return null;
  const modes = modesOfName(d.title);
  const view = modes.find((m) => m !== "edit" && m !== "diff");
  if (!modes.includes("edit") || view === undefined) return null;
  // An SVG's Image cannot show unsaved text.
  if (d.mode === "edit") return view === "image" && isDirty(d) ? null : view;
  // Too large or binary; an SVG shown as an image is fine: it reads again.
  const editable =
    d.load.status !== "loaded" ||
    isEditableText(d) ||
    (d.load.content.kind === "image" && isSvg(d.title));
  return editable ? "edit" : null;
}

export const readsAsText = (d: Pick<Doc, "kind" | "title" | "mode">): boolean =>
  d.kind === "file" && isSvg(d.title) && d.mode !== "image";

/** An SVG switched between Image and its text modes holds the other kind of content. */
export function needsReload(d: Doc): boolean {
  if (d.kind !== "file" || d.load.status !== "loaded") return false;
  const kind = d.load.content.kind;
  if (kind !== "image" && kind !== "text") return false;
  // Also after a rename across types.
  const wantImage = isImageName(d.title) && !readsAsText(d);
  return (kind === "image") !== wantImage;
}

/** By extension, like the backend's `fs::read::image_mime`. */
export const isImageName = (name: string): boolean =>
  /\.(png|jpe?g|gif|webp|svg|bmp|ico|pdf)$/i.test(name);

export const isPdf = (name: string): boolean => /\.pdf$/i.test(name);

export const reloading = (m: DocumentsModel, id: string, token: number): DocumentsModel =>
  update(m, id, (d) => ({ ...d, load: { status: "loading" }, loadToken: token, text: null }));

/** Modes without lines, where a "go to line" cannot land. */
const LINELESS = new Set<DocMode>([
  "preview",
  "table",
  "image",
  "tree",
  "rendered",
  "diff",
  "settings",
]);

function textModeFor(path: string): DocMode {
  // SVG, the tree formats and CSV have no View: their text is in Edit.
  return modesOfName(shownBaseName(path)).includes("view") ? "view" : "edit";
}

/** `token` identifies the read the caller starts for a new tab. Absent `root`: the project. */
export function openFile(
  m: DocumentsModel,
  path: string,
  options: {
    goto?: GoTo;
    mode?: DocMode;
    token?: number;
    preview?: boolean;
    root?: RootKind;
    anchor?: string;
  } = {},
): DocumentsModel {
  const root = options.root ?? "project";
  const existing = m.docs.find((d) => isFileAt(d, path, root));
  if (existing) {
    const kept = options.preview === false && existing.preview ? pin(m, existing.id) : m;
    const docs =
      options.goto || options.mode || options.anchor
        ? kept.docs.map((d) =>
            d.id === existing.id
              ? {
                  ...d,
                  goto: options.goto ?? d.goto,
                  anchor: options.anchor ?? d.anchor ?? null,
                  // A mode without lines, or one the file does not offer (hand-edited state),
                  // becomes the text mode.
                  mode:
                    options.mode ??
                    (options.goto &&
                    (LINELESS.has(d.mode) || !modesOfName(d.title).includes(d.mode))
                      ? textModeFor(path)
                      : d.mode),
                }
              : d,
          )
        : kept.docs;
    return { docs, activeId: existing.id };
  }
  const doc: Doc = {
    id: fileDocId(path, root),
    kind: "file",
    path,
    root,
    title: shownBaseName(path),
    mode: options.mode ?? (options.goto ? textModeFor(path) : defaultMode(path)),
    scrollTop: 0,
    load: { status: "loading" },
    loadToken: options.token ?? 0,
    uid: nextUid++,
    sync: SYNCED,
    text: null,
    goto: options.goto ?? null,
    anchor: options.anchor ?? null,
    preview: options.preview === true,
    tree: null,
  };
  return addTab(m, doc);
}

/** A preview replaces the clean preview tab in its place; one with edits is kept. */
function addTab(m: DocumentsModel, doc: Doc): DocumentsModel {
  const old = doc.preview ? m.docs.find((d) => d.preview) : undefined;
  if (old && !holdsUnsaved(old))
    return { docs: m.docs.map((d) => (d === old ? doc : d)), activeId: doc.id };
  const docs = old ? m.docs.map((d) => (d === old ? { ...d, preview: false } : d)) : m.docs;
  return { docs: [...docs, doc], activeId: doc.id };
}

export const pin = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => (d.preview ? { ...d, preview: false } : d));

/** The lowest N not open, from `number`. */
export function newUntitled(m: DocumentsModel, number = 1): DocumentsModel {
  const used = new Set(
    m.docs.filter((d) => d.kind === "untitled").map((d) => Number(d.title.slice(UNTITLED.length))),
  );
  let n = number;
  while (used.has(n)) n++;
  const doc: Doc = {
    id: `${UNTITLED_ID}${n}`,
    kind: "untitled",
    path: null,
    root: "project",
    title: `${UNTITLED}${n}`,
    mode: "edit",
    scrollTop: 0,
    load: {
      status: "loaded",
      content: { kind: "text", text: "", editable: true, baseline: EMPTY },
    },
    loadToken: 0,
    uid: nextUid++,
    sync: SYNCED,
    text: null,
    goto: null,
    preview: false,
    tree: null,
  };
  return { docs: [...m.docs, doc], activeId: doc.id };
}

export type { ViewId };
/** A string that is no view is its own title. */
export const viewTitle = (view: ViewId): string => {
  const v = parseView(view);
  return v === null ? view : viewTitleOf(v);
};
export const githubPrView = (repo: string, number: number): ViewId =>
  formatView({ kind: "github", repo, number });
export function githubPrOf(view: ViewId | string): { repo: string; number: number } | null {
  const v = parseView(view);
  return v?.kind === "github" ? { repo: v.repo, number: v.number } : null;
}
export const jiraKeyOf = (view: ViewId | string): string | null => {
  const v = parseView(view);
  return v?.kind === "jira" ? v.key : null;
};
export const decisionViewOf = (id: string): ViewId => formatView({ kind: "decision", id });
export function decisionOf(view: ViewId | string): string | null {
  const v = parseView(view);
  return v?.kind === "decision" ? v.id : null;
}
export const taskViewOf = (id: string): ViewId => formatView({ kind: "task", id });
export function taskOf(view: ViewId | string): string | null {
  const v = parseView(view);
  return v?.kind === "task" ? v.id : null;
}
/** Read-only and without a document of the file, so a deleted file's change can be read. */
export const gitDiffView = (path: string): ViewId => formatView({ kind: "gitdiff", path });
/** Null unless relative, without empty, `.` or `..` components. */
function gitDiffPathOf(view: ViewId | string): string | null {
  const v = parseView(view);
  return v?.kind === "gitdiff" ? v.path : null;
}
export const commitView = (hash: string): ViewId => formatView({ kind: "commit", hash });
export const gitHistoryView = (path: string): ViewId => formatView({ kind: "githistory", path });
/** "" for the project folder. */
function gitHistoryPathOf(view: ViewId | string): string | null {
  const v = parseView(view);
  return v?.kind === "githistory" ? v.path : null;
}
export const GIT_CHANGES_VIEW: ViewId = "git-changes";
export const DECISION_HISTORY_VIEW: ViewId = "decision-history";
/** NUL followed by a non-hex letter: never a file tab's id. */
export const VIEW_PREFIX = "\0view:";
export const viewTabId = (view: ViewId): string => `${VIEW_PREFIX}${view}`;
export const viewOf = (d: Doc): ViewId | null =>
  d.kind === "view" ? (d.id.slice(VIEW_PREFIX.length) as ViewId) : null;
/** The decision that a tab shows. */
export function decisionShown(d: Doc): string | null {
  const view = viewOf(d);
  return view && decisionOf(view);
}
export const isViewId = (v: unknown): v is ViewId => parseView(v) !== null;
export const isRemoteView = (v: unknown): boolean => viewHas(v, "remote");

const SETTINGS_ID = viewTabId("settings");
export const isSettings = (d: Doc): boolean => d.id === SETTINGS_ID;

export const fileTabs = (m: Pick<DocumentsModel, "docs">): Doc[] =>
  m.docs.filter((d) => !isSettings(d));

/** `prefer` is the document shown before, else the right-most one. */
export function showDocuments(m: DocumentsModel, prefer: string | null): DocumentsModel {
  if (m.activeId !== SETTINGS_ID) return m;
  const tabs = fileTabs(m);
  const next = tabs.find((d) => d.id === prefer) ?? tabs[tabs.length - 1] ?? null;
  return { ...m, activeId: next?.id ?? null };
}

export function openView(m: DocumentsModel, view: ViewId, preview = false): DocumentsModel {
  const id = viewTabId(view);
  if (m.docs.some((d) => d.id === id)) return { ...(preview ? m : pin(m, id)), activeId: id };
  const doc: Doc = {
    id,
    kind: "view",
    path: null,
    root: "project",
    title: viewTitle(view),
    mode: "view",
    scrollTop: 0,
    load: {
      status: "loaded",
      content: { kind: "text", text: "", editable: false, baseline: EMPTY },
    },
    loadToken: 0,
    uid: nextUid++,
    sync: SYNCED,
    text: null,
    goto: null,
    preview,
    tree: null,
  };
  return addTab(m, doc);
}

export const isWindowView = (view: ViewId | string): boolean => viewHas(view, "movable");

export const isMovable = (d: Doc): boolean =>
  d.kind === "file" ||
  d.kind === "untitled" ||
  (d.kind === "view" && isWindowView(viewOf(d) ?? ""));

/**
 * It gets a uid of this page. A tab of the same file already open here is replaced: the caller
 * keeps one that holds unsaved work.
 */
export function adopt(m: DocumentsModel, doc: Doc, token: number): DocumentsModel {
  let incoming: Doc = { ...doc, uid: nextUid++, loadToken: token, preview: false };
  if (incoming.kind === "untitled") {
    const free = newUntitled(m);
    const made = free.docs[free.docs.length - 1]!;
    incoming = { ...incoming, id: made.id, title: made.title };
  }
  const at = m.docs.findIndex((d) => d.id === incoming.id);
  const docs = at >= 0 ? m.docs.map((d, i) => (i === at ? incoming : d)) : [...m.docs, incoming];
  return { docs, activeId: incoming.id };
}

export const untitledId = (n: number): string => `${UNTITLED_ID}${n}`;
/** Null for another document's id. */
export const untitledTitle = (id: string): string | null =>
  id.startsWith(UNTITLED_ID) ? `Untitled-${id.slice(UNTITLED_ID.length)}` : null;

const EMPTY: Baseline = { mtimeNs: "0", size: 0, sha256: "" };

export function activate(m: DocumentsModel, id: string): DocumentsModel {
  return m.docs.some((d) => d.id === id) ? { ...m, activeId: id } : m;
}

/** The right neighbour, else the left one; never Settings. */
export function close(m: DocumentsModel, id: string): DocumentsModel {
  if (!m.docs.some((d) => d.id === id)) return m;
  const docs = m.docs.filter((d) => d.id !== id);
  if (m.activeId !== id) return { docs, activeId: m.activeId };
  const row = fileTabs(m);
  const i = row.findIndex((d) => d.id === id);
  const rest = row.filter((d) => d.id !== id);
  return { docs, activeId: (i < 0 ? rest[rest.length - 1] : (rest[i] ?? rest[i - 1]))?.id ?? null };
}

export type TabSide = "all" | "left" | "right";

export function tabsOf(m: DocumentsModel, id: string, side: TabSide): Doc[] {
  const row = fileTabs(m);
  const i = row.findIndex((d) => d.id === id);
  if (side === "all" || i < 0) return row;
  return side === "left" ? row.slice(0, i + 1) : row.slice(i);
}

export function othersOf(m: DocumentsModel, id: string): Doc[] {
  return fileTabs(m).filter((d) => d.id !== id);
}

/**
 * Wraps round; null when the row holds no other tab. With Settings active, the row's first or last
 * tab.
 */
export function neighbourOf(m: DocumentsModel, id: string | null, step: number): Doc | null {
  const row = fileTabs(m);
  const i = row.findIndex((d) => d.id === id);
  if (i < 0) return (step > 0 ? row[0] : row[row.length - 1]) ?? null;
  if (row.length < 2) return null;
  return row[(((i + step) % row.length) + row.length) % row.length]!;
}

/** `to` is 0-based and clamped. Settings is not in the row: it keeps its place among the docs. */
export function moveTab(m: DocumentsModel, id: string, to: number): DocumentsModel {
  const row = fileTabs(m);
  const from = row.findIndex((d) => d.id === id);
  if (from < 0) return m;
  const at = Math.max(0, Math.min(row.length - 1, Math.trunc(to)));
  if (at === from) return m;
  const moved = row.filter((d) => d.id !== id);
  moved.splice(at, 0, row[from]!);
  let next = 0;
  return { ...m, docs: m.docs.map((d) => (isSettings(d) ? d : moved[next++]!)) };
}

/** Outermost first; null for tabs that have no path. */
export function foldersOf(d: Doc): string[] | null {
  const view = viewOf(d);
  const path = view !== null ? (gitDiffPathOf(view) ?? gitHistoryPathOf(view) ?? null) : d.path;
  if (path === null || path === "") return null;
  const folders = path.split("/").slice(0, -1).map(shownName);
  return d.root === "project" ? folders : ["AI workspace", ...folders];
}

/**
 * The shortest run of last folders that no other tab of the same title ends with; "" for a file at
 * the top of the project.
 */
export function folderHints(
  tabs: readonly { id: string; title: string; folders: readonly string[] | null }[],
): Map<string, string> {
  const hints = new Map<string, string>();
  const byTitle = new Map<string, (typeof tabs)[number][]>();
  for (const t of tabs) {
    if (t.folders === null) continue;
    byTitle.set(t.title, [...(byTitle.get(t.title) ?? []), t]);
  }
  const tail = (f: readonly string[], k: number) => f.slice(Math.max(0, f.length - k)).join("/");
  for (const group of byTitle.values()) {
    if (group.length < 2) continue;
    for (const t of group) {
      const folders = t.folders!;
      let k = 1;
      while (
        k < folders.length &&
        group.some(
          (o) => o !== t && o.folders!.length >= k && tail(o.folders!, k) === tail(folders, k),
        )
      )
        k++;
      hints.set(t.id, tail(folders, k));
    }
  }
  return hints;
}

const update = (m: DocumentsModel, id: string, fn: (d: Doc) => Doc): DocumentsModel => {
  let changed = false;
  const docs = m.docs.map((d) => {
    if (d.id !== id) return d;
    const next = fn(d);
    changed ||= next !== d;
    return next;
  });
  return changed ? { ...m, docs } : m;
};

export const setMode = (m: DocumentsModel, id: string, mode: DocMode) =>
  update(m, id, (d) => (d.mode === mode ? d : { ...d, mode }));

export const setTree = (m: DocumentsModel, id: string, tree: TreeState) =>
  update(m, id, (d) => (d.tree === tree ? d : { ...d, tree }));

export const setScroll = (m: DocumentsModel, id: string, scrollTop: number) =>
  update(m, id, (d) => (d.scrollTop === scrollTop ? d : { ...d, scrollTop }));

export function edit(m: DocumentsModel, id: string, text: string): DocumentsModel {
  return update(m, id, (d) => {
    const original =
      d.load.status === "loaded" && d.load.content.kind === "text" ? d.load.content.text : "";
    const next = text === original ? null : text;
    if (next === d.text) return d;
    // Edits undone during a conflict: a clean tab takes the disk version, as any clean tab does.
    if (next === null && d.sync.kind === "conflict") return reloadedFrom(d, d.sync.disk);
    return { ...d, text: next, preview: next === null ? d.preview : false };
  });
}

/**
 * Fills only the tab still waiting for that very read: a tab closed and reopened meanwhile has a
 * new token.
 */
export function loaded(m: DocumentsModel, token: number, content: FileContent): DocumentsModel {
  const doc = m.docs.find((d) => d.loadToken === token && d.load.status === "loading");
  if (!doc) return m;
  return update(m, doc.id, (d) => ({
    ...d,
    load: { status: "loaded", content },
  }));
}

export function loadFailed(m: DocumentsModel, token: number, message: string): DocumentsModel {
  const doc = m.docs.find((d) => d.loadToken === token && d.load.status === "loading");
  if (!doc) return m;
  return update(m, doc.id, (d) => ({ ...d, load: { status: "error", message } }));
}

export function saved(
  m: DocumentsModel,
  id: string,
  text: string,
  baseline: Baseline,
): DocumentsModel {
  return update(m, id, (d) => ({
    ...d,
    text: null,
    sync: SYNCED,
    compare: undefined,
    saveError: undefined,
    load: { status: "loaded", content: { kind: "text", text, editable: true, baseline } },
  }));
}

/**
 * The caller must not bind over a dirty tab of the same path. The mode is kept where the new name
 * has it.
 */
export function bind(
  m: DocumentsModel,
  id: string,
  path: string,
  text: string,
  baseline: Baseline,
): DocumentsModel {
  const doc = m.docs.find((d) => d.id === id);
  if (!doc) return m;
  const others = m.docs.filter((d) => d.id !== id && !isFileAt(d, path));
  const title = shownBaseName(path);
  const bound: Doc = {
    ...doc,
    id: fileDocId(path),
    kind: "file",
    path,
    root: "project",
    title,
    mode: modesOfName(title).includes(doc.mode) ? doc.mode : "edit",
    text: null,
    load: { status: "loaded", content: { kind: "text", text, editable: true, baseline } },
    sync: SYNCED,
    preview: false,
    compare: undefined,
    saveError: undefined,
  };
  const at = m.docs.indexOf(doc);
  const docs = [...others];
  docs.splice(Math.min(at, docs.length), 0, bound);
  return { docs, activeId: m.activeId === id ? bound.id : m.activeId };
}

export const dirtyTabAt = (
  m: DocumentsModel,
  path: string,
  id: string,
  root: RootKind = "project",
): Doc | undefined => m.docs.find((d) => d.id !== id && isFileAt(d, path, root) && isDirty(d));

export { movedPath };

export const isFileWithin = (d: Doc, path: string, root: RootKind = "project"): boolean =>
  d.path !== null && d.root === root && isWithin(d.path, path);

export function pathMoved(
  m: DocumentsModel,
  from: string,
  to: string,
  root: RootKind = "project",
): DocumentsModel {
  if (from === "" || !m.docs.some((d) => isFileWithin(d, from, root))) return m;
  let activeId = m.activeId;
  const moved = m.docs.map((d) => {
    if (!isFileWithin(d, from, root)) return d;
    const path = movedPath(d.path!, from, to);
    const id = fileDocId(path, root);
    if (activeId === d.id) activeId = id;
    return { ...d, id, path, title: shownBaseName(path) };
  });
  // A tab already at a new path must not share the id: dropped when it holds nothing unsaved, else
  // it becomes an untitled document with its text.
  const movedIds = new Set(moved.filter((d, i) => d !== m.docs[i]).map((d) => d.id));
  const squatters = moved.filter((d, i) => d === m.docs[i] && movedIds.has(d.id));
  if (squatters.length === 0) return { docs: moved, activeId };
  let r: DocumentsModel = {
    docs: moved.filter((d, i) => d !== m.docs[i] || !movedIds.has(d.id)),
    activeId,
  };
  for (const d of squatters) {
    if (!holdsUnsaved(d)) continue;
    r = newUntitled(r);
    r = edit(r, r.activeId!, currentText(d));
    r = { ...r, activeId };
  }
  return r;
}

export const gotoDone = (m: DocumentsModel, id: string) =>
  update(m, id, (d) => (d.goto === null ? d : { ...d, goto: null }));

export const anchorDone = (m: DocumentsModel, id: string) =>
  update(m, id, (d) => (d.anchor ? { ...d, anchor: null } : d));

/** A touch that changes only the time is no change. */
const sameContents = (a: Baseline | null, b: Baseline | null): boolean =>
  a !== null && b !== null && a.size === b.size && a.sha256 === b.sha256;

const sameNonText = (a: FileContent, b: FileContent): boolean =>
  a.kind !== "text" && JSON.stringify(a) === JSON.stringify(b);

/**
 * The contents the tab is based on mean it is in sync again, its edits kept. A clean tab takes new
 * contents; one with unsaved edits enters `conflict`, whatever the disk version is now (text,
 * binary, too large).
 */
export function diskChanged(m: DocumentsModel, id: string, content: FileContent): DocumentsModel {
  return update(m, id, (d) => {
    if (d.load.status !== "loaded") return d;
    const disk = content.kind === "text" ? content.baseline : null;
    const held = baselineOf(d);
    const unchanged =
      (content.kind === "text" && sameContents(disk, held)) ||
      (held === null && sameNonText(d.load.content, content));
    if (unchanged)
      return d.sync.kind === "synced" || d.sync.kind === "reloaded" ? d : { ...d, sync: SYNCED };
    if (d.text !== null) return { ...d, sync: { kind: "conflict", disk: content } };
    return reloadedFrom(d, content);
  });
}

const reloadedFrom = (d: Doc, content: FileContent): Doc => ({
  ...d,
  text: null,
  compare: undefined,
  load: { status: "loaded", content },
  sync: { kind: "reloaded" },
});

export const diskDeleted = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => (d.sync.kind === "deleted" ? d : { ...d, sync: { kind: "deleted" } }));

export const reloadShown = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => (d.sync.kind === "reloaded" ? { ...d, sync: SYNCED } : d));

/**
 * Null when there is no such pair: not a file read as text, or a conflict whose disk version is not
 * text.
 */
export function compareTexts(d: Doc): { disk: string; mine: string } | null {
  if (d.kind !== "file" || d.load.status !== "loaded" || d.load.content.kind !== "text")
    return null;
  if (d.sync.kind === "conflict")
    return d.sync.disk.kind === "text" ? { disk: d.sync.disk.text, mine: currentText(d) } : null;
  return { disk: d.load.content.text, mine: currentText(d) };
}

export const setCompare = (m: DocumentsModel, id: string, on: boolean): DocumentsModel =>
  update(m, id, (d) => {
    if (on === !!d.compare || (on && compareTexts(d) === null)) return d;
    return { ...d, compare: on ? true : undefined };
  });

/** Null: the banner was dismissed. */
export const saveFailed = (m: DocumentsModel, id: string, message: string | null): DocumentsModel =>
  update(m, id, (d) =>
    (d.saveError ?? null) === message ? d : { ...d, saveError: message ?? undefined },
  );

export const discardMine = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => {
    // With the disk version's own limits: over 5 MiB it stays read-only.
    return d.sync.kind === "conflict" ? reloadedFrom(d, d.sync.disk) : d;
  });
