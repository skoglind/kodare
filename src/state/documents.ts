// Documents model (REQ-DOC-02..05, -12, -14, -15, -17; AC-M3-16..18, -43): one project's open tabs as pure
// transitions. File documents are keyed by their root and wire path (D-026, D-114): a project file by its path, a file
// of the AI workspace outside the project by NUL + "aiws:" + its path; untitled documents by NUL + "untitled:N". No
// wire path can start with NUL followed by a non-hex letter, so the keys never collide (F-T-M3-07-13). File tabs are saved to project.json by state/restore.ts (T-M3-13); the views per
// mode live in ui/documents/.
import type { Baseline, FileContent, RootKind } from "../ipc/types";
import { isWithin, movedPath, shownBaseName } from "./wirePath";
import { validDecisionId } from "./decisions";

/** How a document is shown. Text: "view" | "edit" | "raw"; Markdown adds "preview"; CSV "table" / "edit" only. */
export type DocMode = string;

export type DocLoad =
  | { status: "loading" }
  | { status: "loaded"; content: FileContent }
  | { status: "error"; message: string };

export interface Doc {
  id: string;
  /** Stable for the tab's life: kept through Save As, renames and re-reads (editor states and saves follow it,
   * D-049). */
  uid: number;
  /** A file, an untitled document, or a view of Kodare's own (Settings, T-M9-06). */
  kind: "file" | "untitled" | "view";
  /** Wire path relative to `root`; null for an untitled document. */
  path: string | null;
  /** The root `path` is relative to (D-114, T-M5-02): `project` for every tab but a file of the AI workspace outside
   * the project. */
  root: RootKind;
  /** Shown in the tab: the file name or "Untitled-N". */
  title: string;
  mode: DocMode;
  scrollTop: number;
  load: DocLoad;
  /** Identifies the read that may fill `load`: a read for an earlier opening of this path is ignored. */
  loadToken: number;
  /** The edited text; null while unchanged since the last load or save. */
  text: string | null;
  /** What the file was last read or saved as (null: untitled, or not text). */
  baseline: Baseline | null;
  /** A pending "go to line" (REQ-DOC-17), consumed by the view. */
  goto: GoTo | null;
  /** How the tab relates to the file on disk (file sync, T-M4-04, ADR-0004). */
  sync: SyncState;
  /** A preview tab (REQ-DOC-18): replaced by the next file opened as a preview; an edit or a pin keeps it. At most
   * one per project. */
  preview: boolean;
  /** The tree view's expanded nodes and first row (REQ-DOC-19); null until the tree is used (its default). */
  tree: TreeState | null;
}

/**
 * The tree view's state per tab (kept across tab switches and restarts, like the scroll position): `all` is the base
 * (expand all / collapse all) and the node ids in `flip` differ from it; `top` is the first visible row.
 */
export interface TreeState {
  all: boolean;
  flip: string[];
  top: number;
}

/**
 * File sync (REQ-SYNC-01..05, AC-M4-03..07): `synced`; `reloaded` — replaced from disk a moment ago (a ~2 s
 * indication); `conflict` — changed on disk while the tab has unsaved edits (Save blocked; `disk` is what the file
 * holds now, as read; `viewing` shows it read-only when it is text); `deleted` — gone from disk (Save recreates it).
 */
export type SyncState =
  | { kind: "synced" }
  | { kind: "reloaded" }
  | { kind: "conflict"; disk: FileContent; viewing: boolean }
  | { kind: "deleted" };

export const SYNCED: SyncState = { kind: "synced" };

export interface GoTo {
  /** 1-based. */
  line: number;
  /** Selected `[start, end)` in UTF-16 units within the line. */
  range?: [number, number];
}

export interface DocumentsModel {
  docs: readonly Doc[];
  activeId: string | null;
}

export const EMPTY_DOCUMENTS: DocumentsModel = { docs: [], activeId: null };

const UNTITLED = "Untitled-";
const UNTITLED_ID = "\0untitled:";
/** The key prefix of a file of the AI workspace outside the project (T-M5-02); `i` is not a hex digit (D-026). */
const AIWS_ID = "\0aiws:";

/** The tab id of file `path` under `root`: a project file's id is its wire path, as before T-M5-02. */
export const fileDocId = (path: string, root: RootKind = "project"): string =>
  root === "project" ? path : `${AIWS_ID}${path}`;

/** Whether tab `d` shows file `path` of `root`. */
export const isFileAt = (d: Doc, path: string, root: RootKind = "project"): boolean =>
  d.kind === "file" && d.path === path && d.root === root;

/** The fs commands' trailing `root` argument for `root`: none for the project, so project calls are unchanged. */
export const rootArg = (root: RootKind): [] | [RootKind] => (root === "project" ? [] : [root]);

export const isDirty = (d: Doc): boolean => d.text !== null;

/**
 * Whether closing the tab would lose text: unsaved changes, or a file deleted on disk whose tab still holds the only
 * copy (Save recreates it, AC-M4-06). Closing such a tab asks first (F-M4-R-07).
 */
export const holdsUnsaved = (d: Doc): boolean =>
  isDirty(d) || (d.sync.kind === "deleted" && isEditableText(d));

/** Whether the document holds text that can be edited and saved. */
export const isEditableText = (d: Doc): boolean =>
  d.load.status === "loaded" && d.load.content.kind === "text" && d.load.content.editable;

/**
 * A stable, selector-safe key for the DOM (`data-doc-id`): a project file's wire path as it is; everything else starts
 * with "/", which no wire path does — "/aiws/<path>" (an AI-workspace file, T-M5-07), "/untitled/N", "/view/<id>" —
 * so a project file literally named `aiws:foo` or `untitled:1` never shares a DOM id with another tab.
 */
export const domId = (d: Doc): string =>
  d.kind === "untitled"
    ? `/untitled/${d.id.slice(UNTITLED_ID.length)}`
    : d.kind === "view"
      ? `/view/${viewOf(d)}`
      : d.root !== "project"
        ? `/aiws/${d.id.slice(AIWS_ID.length)}`
        : d.id;

/** The file name of a wire path; a non-UTF-8 name is decoded lossily, as the Explorer shows it (F-T-M3-07-14). */
export function titleOf(path: string): string {
  return shownBaseName(path);
}

/** Tab uids (unique for the app's life). */
let nextUid = 1;

/** The key of a tab's kept editor state (undo, caret): its uid, which survives Save As, renames and re-reads
 * (F-M3-A-04, F-T-M4-01-01). */
export const editorKey = (d: Doc): string => `u${d.uid}`;

/**
 * Whether two tab lists are the same set of tabs for what is kept outside the store (F-M4-Q-05): the same tabs in
 * the same order, with the same paths and conflicts. An edit, a scroll or a load changes none of these, so the work
 * that follows the tab set (watch set, editor-state pruning) is skipped on keystrokes.
 */
export function sameTabSet(a: readonly Doc[], b: readonly Doc[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((d, i) => {
    const e = b[i]!;
    return (
      d.uid === e.uid &&
      d.kind === e.kind &&
      d.path === e.path &&
      d.root === e.root &&
      (d.sync.kind === "conflict") === (e.sync.kind === "conflict")
    );
  });
}

/** The text currently shown: the edit, else the loaded text, else "". */
export function currentText(d: Doc): string {
  if (d.text !== null) return d.text;
  return d.load.status === "loaded" && d.load.content.kind === "text" ? d.load.content.text : "";
}

/** CSV and TSV files (a table view, REQ-DOC-09). */
/** HTML pages: shown rendered (REQ-DOC-20, D-068: no text View). */
export const isHtml = (name: string): boolean => /\.html?$/i.test(name);

export const isCsv = (name: string): boolean => /\.(csv|tsv|tab)$/i.test(name);

/** SVG files: shown as an image, or as text in View / Edit (D-044). */
export const isSvg = (name: string): boolean => /\.svg$/i.test(name);

/** Files with a tree view (REQ-DOC-19, -21): JSON, JSONC, JSON Lines, YAML, TOML and CSS (`.ipynb` is not). Must
 * match `treeFormatOf` in ui/documents/tree/parse.ts. */
export const hasTree = (name: string): boolean =>
  /\.(json|jsonc|geojson|webmanifest|jsonl|ndjson|ya?ml|toml|css)$/i.test(name);

/** Default mode for a file: the first of its modes (`modesOfName`). */
export function defaultMode(path: string): DocMode {
  // By the shown name: a non-UTF-8 name's wire path is hex (F-T-M3-11-06).
  return modesOfName(titleOf(path))[0]!;
}

/** The modes a file offers, the default first (REQ-DOC-06, -09; D-044, D-060): Markdown Preview / Edit (D-068: no Raw), HTML Rendered / Edit, CSV
 * Table / Edit, SVG Image / Edit, other images Image only, structured files Tree / Edit (D-057, D-064: the tree
 * is their view), other text View / Edit. A type with a view of its own has no text View (D-064, D-068). Every text
 * file also has Diff: its uncommitted change from Git (source 14, F14-12). */
export function modesOfName(name: string): DocMode[] {
  if (/\.(md|markdown)$/i.test(name)) return ["preview", "edit", "diff"];
  if (isHtml(name)) return ["rendered", "edit", "diff"];
  if (isSvg(name)) return ["image", "edit", "diff"];
  if (isImageName(name)) return ["image"];
  if (isCsv(name)) return ["table", "edit", "diff"];
  if (hasTree(name)) return ["tree", "edit", "diff"];
  return ["view", "edit", "diff"];
}

/** Whether `doc` is read as text although its type is an image (an SVG in View / Edit, D-044). */
export const readsAsText = (d: Pick<Doc, "kind" | "title" | "mode">): boolean =>
  d.kind === "file" && isSvg(d.title) && d.mode !== "image";

/** Whether `d` must be read again after a mode switch: an SVG switched between Image and its text modes holds the
 * other kind of content. */
export function needsReload(d: Doc): boolean {
  if (d.kind !== "file" || d.load.status !== "loaded") return false;
  const kind = d.load.content.kind;
  if (kind !== "image" && kind !== "text") return false;
  // Also after a rename across types: a text file renamed to `.png`, an image renamed to `.txt` (F-M3-R-03).
  const wantImage = isImageName(d.title) && !readsAsText(d);
  return (kind === "image") !== wantImage;
}

/** File names the backend reads as bytes (by extension, like `fs::read::image_mime`): images and PDF. */
export const isImageName = (name: string): boolean =>
  /\.(png|jpe?g|gif|webp|svg|bmp|ico|pdf)$/i.test(name);

/** PDFs: read as bytes like images, shown with pdf.js, no modes (REQ-DOC-23). */
export const isPdf = (name: string): boolean => /\.pdf$/i.test(name);

/** Starts reading `id` again (its content is replaced when the read with `token` arrives). */
export const reloading = (m: DocumentsModel, id: string, token: number): DocumentsModel =>
  update(m, id, (d) => ({ ...d, load: { status: "loading" }, loadToken: token, text: null }));

/** Modes without lines, where a "go to line" cannot land. */
const LINELESS = new Set<DocMode>(["preview", "table", "image", "tree", "rendered", "diff"]);

/** The text mode a "go to line" opens (D-031, F-T-M3-10-05): View for plain text, else Edit. */
export function textModeFor(path: string): DocMode {
  // SVG (D-060), the tree formats (D-064) and CSV (D-068) have no View: their text is in Edit.
  return modesOfName(titleOf(path)).includes("view") ? "view" : "edit";
}

/**
 * Opens `path` (or activates its tab), optionally at a line (REQ-DOC-17); `mode` overrides the default. With a line,
 * a mode without lines (Preview, Table) becomes the file's text mode.
 * `token` identifies the read the caller starts for a new tab. `root`: the root `path` is relative to (absent = the
 * project, D-114); the same path under the two roots is two tabs.
 */
export function openFile(
  m: DocumentsModel,
  path: string,
  options: {
    goto?: GoTo;
    mode?: DocMode;
    token?: number;
    preview?: boolean;
    root?: RootKind;
  } = {},
): DocumentsModel {
  const root = options.root ?? "project";
  const existing = m.docs.find((d) => isFileAt(d, path, root));
  if (existing) {
    // Opened to keep (a double click, Enter): a preview tab becomes a normal one (REQ-DOC-18).
    const kept = options.preview === false && existing.preview ? pin(m, existing.id) : m;
    const docs =
      options.goto || options.mode
        ? kept.docs.map((d) =>
            d.id === existing.id
              ? {
                  ...d,
                  goto: options.goto ?? d.goto,
                  // With a line: a mode without lines, and Markdown in Raw, become the text mode (D-031,
                  // F-M3-R-04).
                  mode:
                    options.mode ??
                    (options.goto &&
                    (LINELESS.has(d.mode) || (d.mode === "raw" && textModeFor(path) === "edit"))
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
    title: titleOf(path),
    mode: options.mode ?? (options.goto ? textModeFor(path) : defaultMode(path)),
    scrollTop: 0,
    load: { status: "loading" },
    loadToken: options.token ?? 0,
    uid: nextUid++,
    sync: SYNCED,
    text: null,
    baseline: null,
    goto: options.goto ?? null,
    preview: options.preview === true,
    tree: null,
  };
  // A preview replaces the clean preview tab in its place (REQ-DOC-18); a preview tab with edits is kept as a normal
  // tab (it cannot normally have any: an edit pins it).
  const old = doc.preview ? m.docs.find((d) => d.preview) : undefined;
  if (old && !holdsUnsaved(old))
    return { docs: m.docs.map((d) => (d === old ? doc : d)), activeId: doc.id };
  const docs = old ? m.docs.map((d) => (d === old ? { ...d, preview: false } : d)) : m.docs;
  return { docs: [...docs, doc], activeId: doc.id };
}

/** A preview tab becomes a normal tab that stays open (REQ-DOC-18). */
export const pin = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => (d.preview ? { ...d, preview: false } : d));

/** A new empty "Untitled-N" (the lowest N not open), editable (REQ-DOC-14). */
export function newUntitled(m: DocumentsModel): DocumentsModel {
  const used = new Set(
    m.docs.filter((d) => d.kind === "untitled").map((d) => Number(d.title.slice(UNTITLED.length))),
  );
  let n = 1;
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
    baseline: null,
    goto: null,
    preview: false,
    tree: null,
  };
  return { docs: [...m.docs, doc], activeId: doc.id };
}

/** Views that open as Documents tabs (T-M9-06). */
export type ViewId =
  | "settings"
  | `jira:${string}`
  | `github:${string}#${number}`
  | `decision:${string}`
  | "decision-history";
/** A view's tab title (a decision's is its id; the Documents panel adds the title once the summary has it). */
export const viewTitle = (view: ViewId): string => {
  if (view === "settings") return "Settings";
  if (view === "decision-history") return "Decision history";
  if (view.startsWith("jira:")) return view.slice("jira:".length);
  if (view.startsWith("decision:")) return view.slice("decision:".length);
  const pr = githubPrOf(view);
  if (pr) return `${pr.repo.slice(pr.repo.indexOf("/") + 1)}#${pr.number}`;
  return view;
};
/** A GitHub repository name (`owner/name`), as the backend checks it (T-CHG-13). */
export const validRepo = (repo: string): boolean =>
  /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/.test(repo) &&
  repo.split("/").every((p) => p !== "." && p !== "..");
/** The view of pull request `number` of `repo`. */
export const githubPrView = (repo: string, number: number): ViewId => `github:${repo}#${number}`;
/** The repository and number of a pull-request view (T-CHG-13), else null. */
export function githubPrOf(view: ViewId | string): { repo: string; number: number } | null {
  const m = /^github:([^#]+)#([0-9]{1,10})$/.exec(view);
  if (!m || !validRepo(m[1]!)) return null;
  return { repo: m[1]!, number: Number(m[2]) };
}
/** The issue key of a Jira issue view (T-M11-04), else null. */
export const jiraKeyOf = (view: ViewId): string | null =>
  view.startsWith("jira:") ? view.slice("jira:".length) : null;
/** A Jira issue key (`ABC-123`), as the backend checks it. */
export const validIssueKey = (key: string): boolean =>
  /^[A-Z][A-Z0-9_]{1,9}-[0-9]{1,10}$/.test(key);
/** The view of decision `id` (`DEC-NNNNNN`) of the project's decisions folder (T-M7-01). */
export const decisionViewOf = (id: string): ViewId => `decision:${id}`;
/** The decision id of a decision view (T-M7-01), else null. */
export function decisionOf(view: ViewId | string): string | null {
  if (!view.startsWith("decision:")) return null;
  const id = view.slice("decision:".length);
  return validDecisionId(id) ? id : null;
}
/** The project's decisions, open and closed, with filter and search (T-M7-03). */
export const DECISION_HISTORY_VIEW: ViewId = "decision-history";
/**
 * The tab id of view `view`. It starts with NUL followed by a non-hex letter, which no wire path can (D-026: NUL only
 * before lower-case hex), so it never equals a file tab's id (F-M9-R-09).
 */
const VIEW_PREFIX = "\0view:";
export const viewTabId = (view: ViewId): string => `${VIEW_PREFIX}${view}`;
export const viewOf = (d: Doc): ViewId | null =>
  d.kind === "view" ? (d.id.slice(VIEW_PREFIX.length) as ViewId) : null;
export const isViewId = (v: unknown): v is ViewId =>
  v === "settings" ||
  v === DECISION_HISTORY_VIEW ||
  (typeof v === "string" && v.startsWith("jira:") && validIssueKey(v.slice(5))) ||
  (typeof v === "string" && githubPrOf(v) !== null) ||
  (typeof v === "string" && decisionOf(v) !== null);

/** The Settings view: a tab of the right panel's own ("Documents | Settings", D-095), not in the documents' tab row. */
export const SETTINGS_ID = viewTabId("settings");
export const isSettings = (d: Doc): boolean => d.id === SETTINGS_ID;

/** The documents' tab row: every tab but Settings. */
export const fileTabs = (m: Pick<DocumentsModel, "docs">): Doc[] =>
  m.docs.filter((d) => !isSettings(d));

/**
 * The right panel's "Documents" tab (D-095): with Settings active, `prefer` (the document shown before) becomes
 * active again, else the right-most document, else none.
 */
export function showDocuments(m: DocumentsModel, prefer: string | null): DocumentsModel {
  if (m.activeId !== SETTINGS_ID) return m;
  const tabs = fileTabs(m);
  const next = tabs.find((d) => d.id === prefer) ?? tabs[tabs.length - 1] ?? null;
  return { ...m, activeId: next?.id ?? null };
}

/** Opens (or activates) view `view` as a tab. */
export function openView(m: DocumentsModel, view: ViewId): DocumentsModel {
  const id = viewTabId(view);
  if (m.docs.some((d) => d.id === id)) return { ...m, activeId: id };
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
    baseline: null,
    goto: null,
    preview: false,
    tree: null,
  };
  return { docs: [...m.docs, doc], activeId: id };
}

/** The id of untitled document N (tests, E2E). */
export const untitledId = (n: number): string => `${UNTITLED_ID}${n}`;

const EMPTY: Baseline = { mtimeNs: "0", size: 0, sha256: "" };

export function activate(m: DocumentsModel, id: string): DocumentsModel {
  return m.docs.some((d) => d.id === id) ? { ...m, activeId: id } : m;
}

/**
 * Closes a tab; closing the active one activates its right neighbour, else the left one (AC-M3-17) — in the
 * documents' tab row: Settings is never the neighbour (D-095).
 */
export function close(m: DocumentsModel, id: string): DocumentsModel {
  if (!m.docs.some((d) => d.id === id)) return m;
  const docs = m.docs.filter((d) => d.id !== id);
  if (m.activeId !== id) return { docs, activeId: m.activeId };
  const row = fileTabs(m);
  const i = row.findIndex((d) => d.id === id);
  const rest = row.filter((d) => d.id !== id);
  return { docs, activeId: (i < 0 ? rest[rest.length - 1] : (rest[i] ?? rest[i - 1]))?.id ?? null };
}

/** Which tabs a "… all" menu item acts on: every tab, or the tab and those to its left / right (D-066). */
export type TabSide = "all" | "left" | "right";

/** The tabs of `side` relative to `id`, the tab itself included, in tab order. */
export function tabsOf(m: DocumentsModel, id: string, side: TabSide): Doc[] {
  const row = fileTabs(m);
  const i = row.findIndex((d) => d.id === id);
  if (side === "all" || i < 0) return row;
  return side === "left" ? row.slice(0, i + 1) : row.slice(i);
}

/** The tabs "Close others" would close (dirty ones then ask, one by one); never Settings (D-095). */
export function othersOf(m: DocumentsModel, id: string): Doc[] {
  return fileTabs(m).filter((d) => d.id !== id);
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

/** An edit: dirty while the text differs from what was loaded or saved (REQ-DOC-04). */
export function edit(m: DocumentsModel, id: string, text: string): DocumentsModel {
  return update(m, id, (d) => {
    const original =
      d.load.status === "loaded" && d.load.content.kind === "text" ? d.load.content.text : "";
    const next = text === original ? null : text;
    if (next === d.text) return d;
    // Edits undone during a conflict: a clean tab takes the disk version, as any clean tab does (F-T-M4-04-03).
    if (next === null && d.sync.kind === "conflict") return reloadedFrom(d, d.sync.disk);
    // An edit keeps a preview tab (REQ-DOC-18).
    return { ...d, text: next, preview: next === null ? d.preview : false };
  });
}

/**
 * The read with `token` arrived. It fills only the tab still waiting for that very read: a tab closed and reopened
 * meanwhile has a new token, and a tab renamed meanwhile still matches (F-T-M3-07-04, -12).
 */
export function loaded(m: DocumentsModel, token: number, content: FileContent): DocumentsModel {
  const doc = m.docs.find((d) => d.loadToken === token && d.load.status === "loading");
  if (!doc) return m;
  return update(m, doc.id, (d) => ({
    ...d,
    load: { status: "loaded", content },
    baseline: content.kind === "text" ? content.baseline : null,
  }));
}

export function loadFailed(m: DocumentsModel, token: number, message: string): DocumentsModel {
  const doc = m.docs.find((d) => d.loadToken === token && d.load.status === "loading");
  if (!doc) return m;
  return update(m, doc.id, (d) => ({ ...d, load: { status: "error", message } }));
}

/** Saved as `text` with `baseline`: clean again; the saved text becomes the loaded text. */
export function saved(
  m: DocumentsModel,
  id: string,
  text: string,
  baseline: Baseline,
): DocumentsModel {
  return update(m, id, (d) => ({
    ...d,
    text: null,
    baseline,
    sync: SYNCED,
    load: { status: "loaded", content: { kind: "text", text, editable: true, baseline } },
  }));
}

/**
 * An untitled document saved at `path` (a project file: the save dialog shows the project) becomes that file's tab and
 * keeps its editing mode (AC-M3-43). A clean tab of the same path is replaced; the caller must not bind over a dirty
 * one (F-T-M3-07-05).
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
  const bound: Doc = {
    ...doc,
    id: fileDocId(path),
    kind: "file",
    path,
    root: "project",
    title: titleOf(path),
    text: null,
    baseline,
    load: { status: "loaded", content: { kind: "text", text, editable: true, baseline } },
  };
  const at = m.docs.indexOf(doc);
  const docs = [...others];
  docs.splice(Math.min(at, docs.length), 0, bound);
  return { docs, activeId: m.activeId === id ? bound.id : m.activeId };
}

/** A dirty tab other than `id` already showing `path` of `root`. */
export const dirtyTabAt = (
  m: DocumentsModel,
  path: string,
  id: string,
  root: RootKind = "project",
): Doc | undefined => m.docs.find((d) => d.id !== id && isFileAt(d, path, root) && isDirty(d));

/** Where `path` is after `from` was renamed or moved to `to`. */
export { movedPath };

/** Whether tab `d` shows a file at or below `path` of `root`. */
export const isFileWithin = (d: Doc, path: string, root: RootKind = "project"): boolean =>
  d.path !== null && d.root === root && isWithin(d.path, path);

/** After `from` was renamed or moved to `to` (both under `root`): tabs at or below it follow (title, id) (AC-M3-15,
 * AC-M3-34). */
export function pathMoved(
  m: DocumentsModel,
  from: string,
  to: string,
  root: RootKind = "project",
): DocumentsModel {
  if (from === "" || !m.docs.some((d) => isFileWithin(d, from, root))) return m;
  let activeId = m.activeId;
  const docs = m.docs.map((d) => {
    if (!isFileWithin(d, from, root)) return d;
    const path = movedPath(d.path!, from, to);
    const id = fileDocId(path, root);
    if (activeId === d.id) activeId = id;
    return { ...d, id, path, title: titleOf(path) };
  });
  return { docs, activeId };
}

/** Consumes a pending go-to (the view applied it). */
export const gotoDone = (m: DocumentsModel, id: string) =>
  update(m, id, (d) => (d.goto === null ? d : { ...d, goto: null }));

/** Whether `a` and `b` describe the same file contents (a touch that changes only the time is no change). */
const sameContents = (a: Baseline | null, b: Baseline | null): boolean =>
  a !== null && b !== null && a.size === b.size && a.sha256 === b.sha256;

/** Whether two reads of a file that is not text found the same thing (an image's or binary's size and type). */
const sameNonText = (a: FileContent, b: FileContent): boolean =>
  a.kind !== "text" && JSON.stringify(a) === JSON.stringify(b);

/**
 * The file of tab `id` was read again after the watcher reported it (AC-M4-03, -04, -07). The contents the tab is
 * based on (the app's own save, a touch, a change undone on disk) mean the tab is in sync again, its edits kept. A
 * clean tab takes new contents in place (`reloaded`); a tab with unsaved edits keeps them and enters `conflict` with
 * the disk version, whatever it is now (text, binary, too large: F-T-M4-04-01). A deleted file that came back is
 * handled the same way.
 */
export function diskChanged(m: DocumentsModel, id: string, content: FileContent): DocumentsModel {
  return update(m, id, (d) => {
    if (d.load.status !== "loaded") return d;
    const disk = content.kind === "text" ? content.baseline : null;
    const unchanged =
      (content.kind === "text" && sameContents(disk, d.baseline)) ||
      (d.baseline === null && sameNonText(d.load.content, content));
    if (unchanged)
      return d.sync.kind === "synced" || d.sync.kind === "reloaded" ? d : { ...d, sync: SYNCED };
    if (d.text !== null) {
      // A new disk version during a conflict keeps what the user is looking at (F-T-M4-04-15).
      const viewing = d.sync.kind === "conflict" && d.sync.viewing && content.kind === "text";
      return { ...d, sync: { kind: "conflict", disk: content, viewing } };
    }
    return reloadedFrom(d, content);
  });
}

/** A tab showing `content` as read from disk now, without edits. */
const reloadedFrom = (d: Doc, content: FileContent): Doc => ({
  ...d,
  text: null,
  baseline: content.kind === "text" ? content.baseline : null,
  load: { status: "loaded", content },
  sync: { kind: "reloaded" },
});

/** The file of tab `id` is gone from disk (AC-M4-06); the tab keeps what it shows. */
export const diskDeleted = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => (d.sync.kind === "deleted" ? d : { ...d, sync: { kind: "deleted" } }));

/** The "reloaded" indication is over. */
export const reloadShown = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => (d.sync.kind === "reloaded" ? { ...d, sync: SYNCED } : d));

/** Conflict: show the disk version read-only, or back to mine. */
export const viewDisk = (m: DocumentsModel, id: string, viewing: boolean): DocumentsModel =>
  update(m, id, (d) => (d.sync.kind === "conflict" ? { ...d, sync: { ...d.sync, viewing } } : d));

/** Conflict: drop my edits and take the disk version (confirmed by the user). */
export const discardMine = (m: DocumentsModel, id: string): DocumentsModel =>
  update(m, id, (d) => {
    // The disk version as read, with its own limits (over 5 MiB stays read-only, F-T-M4-04-11).
    return d.sync.kind === "conflict" ? reloadedFrom(d, d.sync.disk) : d;
  });
