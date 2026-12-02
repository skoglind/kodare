// Documents and Ctrl+P recents in project.json (REQ-PER-02, -07; REQ-SEC-04; AC-M3-27): what is saved from the
// documents model, and what of a saved state may be restored. Saved paths are untrusted (the file may be edited by
// hand): only plausible relative wire paths are tried, and the backend's guard checks each again when it is read.
import type { ProjectState, RootKind } from "../ipc/types";
import {
  decisionOf,
  githubPrOf,
  taskOf,
  DECISION_HISTORY_VIEW,
  fileDocId,
  modesOfName,
  titleOf,
  isViewId,
  viewOf,
  viewTabId,
  type DocumentsModel,
  type TreeState,
  type ViewId,
} from "./documents";
import { RECENTS_MAX } from "./quickOpen";

export type SavedDocuments = ProjectState["documents"];

/**
 * A relative wire path that could name a file in the project (D-026): no absolute path, no empty, `.` or `..`
 * component, no control characters except a non-UTF-8 component's leading NUL followed by lower-case hex.
 */
export function plausiblePath(path: unknown): path is string {
  if (typeof path !== "string" || path === "" || path.length > 4096) return false;
  return path.split("/").every((c) => {
    if (c === "" || c === "." || c === "..") return false;
    if (c.startsWith("\0")) return /^\0(?:[0-9a-f]{2})+$/.test(c);
    // eslint-disable-next-line no-control-regex
    return !/[\u0000-\u001f\u007f]/.test(c);
  });
}

/**
 * The saved form of the open documents: file tabs and view tabs (Settings), never untitled documents; the active one
 * among them.
 */
export function savedDocuments(m: DocumentsModel): SavedDocuments {
  // Of the views Settings, Jira issues, pull requests (D-098; T-INV-64, DOC-12), decisions (AC-M7-08; read again from
  // the local decisions folder) and tasks (T-TASK-e; read again from the tasks folder).
  const kept = m.docs.filter((d) => {
    const view = viewOf(d);
    return (
      (d.kind === "file" && d.path !== null) ||
      view === "settings" ||
      view?.startsWith("jira:") ||
      (view !== null && githubPrOf(view) !== null) ||
      view === DECISION_HISTORY_VIEW ||
      (view !== null && decisionOf(view) !== null) ||
      (view !== null && taskOf(view) !== null)
    );
  });
  const active = kept.findIndex((d) => d.id === m.activeId);
  return {
    tabs: kept.map((d) => {
      const view = viewOf(d);
      if (view) return { path: "", view, mode: d.mode, scrollTop: 0 };
      return {
        path: d.path!,
        mode: d.mode,
        scrollTop: d.scrollTop,
        ...(d.preview ? { preview: true } : {}),
        ...(d.tree ? { tree: d.tree } : {}),
        // Only a file of the AI workspace outside the project names its root (T-M5-02): older files stay valid.
        ...(d.root !== "project" ? { root: d.root } : {}),
      };
    }),
    active: active < 0 ? null : active,
  };
}

/** Views restored from project.json: Settings, Jira issues, pull requests, decisions, the decision history and tasks
 * (an agent-output tab of an older version is dropped). */
const restorableView = (v: string | undefined): v is ViewId =>
  v !== undefined &&
  isViewId(v) &&
  (v === "settings" ||
    v.startsWith("jira:") ||
    githubPrOf(v) !== null ||
    v === DECISION_HISTORY_VIEW ||
    decisionOf(v) !== null ||
    taskOf(v) !== null);

/** A saved file tab's root (T-M5-02): absent is the project; a root this version does not know is null (dropped). */
const rootOf = (t: SavedDocuments["tabs"][number]): RootKind | null =>
  t.root === undefined || t.root === "project"
    ? "project"
    : t.root === "aiWorkspace" || t.root === "prompts"
      ? t.root
      : null;

/** A saved tab's key, its tab id: a file's id (its path, D-114), or for a view tab, the view's tab id. */
const keyOf = (t: SavedDocuments["tabs"][number]): string | null => {
  if (t.view !== undefined) return restorableView(t.view) ? viewTabId(t.view) : null;
  const root = rootOf(t);
  return root === null ? null : fileDocId(t.path, root);
};

/**
 * The saved tabs worth trying (plausible paths and known views, each once) and the saved active tab (its tab id: a
 * project file's path, or a view's tab id). For a view tab `path` is its tab id and `view` names it. A file of the AI
 * workspace outside the project has `root: "aiWorkspace"` (T-M5-02; absent: the project).
 */
export function restorableTabs(saved: SavedDocuments): {
  tabs: {
    path: string;
    view: ViewId | null;
    mode: string;
    scrollTop: number;
    preview: boolean;
    tree: TreeState | null;
    root?: RootKind;
  }[];
  active: string | null;
} {
  const seen = new Set<string>();
  const tabs = saved.tabs.filter((t) => {
    const key = keyOf(t);
    if (key === null || (t.view === undefined && !plausiblePath(t.path)) || seen.has(key))
      return false;
    seen.add(key);
    return true;
  });
  const activeTab = saved.active === null ? undefined : saved.tabs[saved.active];
  const activeKey = activeTab ? keyOf(activeTab) : null;
  return {
    tabs: tabs.map((t) =>
      restorableView(t.view)
        ? {
            path: viewTabId(t.view),
            view: t.view,
            mode: "view",
            scrollTop: 0,
            preview: false,
            tree: null,
          }
        : {
            path: t.path,
            view: null,
            // A mode the file does not offer (hand-edited, or the file renamed to another type) becomes its default
            // (F-T-M3-13-05).
            mode: modesOfName(titleOf(t.path)).includes(t.mode) ? t.mode : "",
            scrollTop: Number.isFinite(t.scrollTop) && t.scrollTop > 0 ? t.scrollTop : 0,
            preview: t.preview === true,
            tree: restorableTreeState(t.tree),
            ...(rootOf(t) === "aiWorkspace" || rootOf(t) === "prompts"
              ? { root: rootOf(t) as "aiWorkspace" | "prompts" }
              : {}),
          },
    ),
    active: activeKey !== null && seen.has(activeKey) ? activeKey : null,
  };
}

/** At most this many flipped tree nodes are kept per tab (a saved state is untrusted and stays small). */
export const MAX_FLIPS = 2000;

/** A saved tree state, checked: anything malformed becomes null (the default). */
export function restorableTreeState(saved: unknown): TreeState | null {
  if (typeof saved !== "object" || saved === null) return null;
  const s = saved as Partial<Record<keyof TreeState, unknown>>;
  if (typeof s.all !== "boolean" || !Array.isArray(s.flip)) return null;
  const flip = s.flip.filter((f): f is string => typeof f === "string" && f.length <= 4096);
  const top =
    typeof s.top === "number" && Number.isFinite(s.top) && s.top > 0 ? Math.floor(s.top) : 0;
  return { all: s.all, flip: flip.slice(-MAX_FLIPS), top };
}

/** The saved recents worth keeping: plausible paths, each once, at most 50. */
export function restorableRecents(saved: unknown): string[] {
  if (!Array.isArray(saved)) return [];
  return [...new Set(saved.filter(plausiblePath))].slice(0, RECENTS_MAX);
}
