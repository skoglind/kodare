// Saved paths are untrusted (the file may be edited by hand): only plausible relative wire paths
// are tried, and the backend's guard checks each again.
import type { ProjectState, RootKind } from "../ipc/types";
import {
  fileDocId,
  modesOfName,
  isViewId,
  viewOf,
  viewTabId,
  type DocumentsModel,
  type TreeState,
  type ViewId,
} from "./documents";
import { shownBaseName } from "./wirePath";
import { RECENTS_MAX } from "./quickOpen";
import { plausiblePath } from "./paths";

type SavedDocuments = ProjectState["documents"];

export function savedDocuments(m: DocumentsModel): SavedDocuments {
  const kept = m.docs.filter((d) => (d.kind === "file" && d.path !== null) || viewOf(d) !== null);
  const active = kept.findIndex((d) => d.id === m.activeId);
  return {
    tabs: kept.map((d) => {
      const view = viewOf(d);
      if (view)
        return {
          path: "",
          view,
          mode: d.mode,
          scrollTop: 0,
          ...(d.preview ? { preview: true } : {}),
        };
      return {
        path: d.path!,
        mode: d.mode,
        scrollTop: d.scrollTop,
        ...(d.preview ? { preview: true } : {}),
        ...(d.tree ? { tree: d.tree } : {}),
        // Older files name no root and stay valid.
        ...(d.root !== "project" ? { root: d.root } : {}),
      };
    }),
    active: active < 0 ? null : active,
  };
}

const restorableView = (v: string | undefined): v is ViewId => isViewId(v);

/** Absent is the project; a root this version does not know is null (dropped). */
const rootOf = (t: SavedDocuments["tabs"][number]): RootKind | null =>
  t.root === undefined || t.root === "project"
    ? "project"
    : t.root === "aiWorkspace"
      ? t.root
      : null;

const keyOf = (t: SavedDocuments["tabs"][number]): string | null => {
  if (t.view !== undefined) return restorableView(t.view) ? viewTabId(t.view) : null;
  const root = rootOf(t);
  return root === null ? null : fileDocId(t.path, root);
};

/** `path` is a view tab's tab id, and `view` names it. */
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
            preview: t.preview === true,
            tree: null,
          }
        : {
            path: t.path,
            view: null,
            // A mode the file does not offer (hand-edited, or the file renamed) becomes its
            // default.
            mode: modesOfName(shownBaseName(t.path)).includes(t.mode) ? t.mode : "",
            scrollTop: t.scrollTop > 0 ? t.scrollTop : 0,
            preview: t.preview === true,
            tree: restorableTreeState(t.tree),
            ...(rootOf(t) === "aiWorkspace" ? { root: "aiWorkspace" as const } : {}),
          },
    ),
    active: activeKey !== null && seen.has(activeKey) ? activeKey : null,
  };
}

/** A saved state is untrusted and stays small. */
export const MAX_FLIPS = 2000;

/** Anything malformed becomes null (the default). */
export function restorableTreeState(saved: unknown): TreeState | null {
  if (typeof saved !== "object" || saved === null) return null;
  const s = saved as Partial<Record<keyof TreeState, unknown>>;
  if (typeof s.all !== "boolean" || !Array.isArray(s.flip)) return null;
  const flip = s.flip.filter((f): f is string => typeof f === "string" && f.length <= 4096);
  const top =
    typeof s.top === "number" && Number.isFinite(s.top) && s.top > 0 ? Math.floor(s.top) : 0;
  return { all: s.all, flip: flip.slice(-MAX_FLIPS), top };
}

export function restorableRecents(saved: string[]): string[] {
  return [...new Set(saved.filter(plausiblePath))].slice(0, RECENTS_MAX);
}
