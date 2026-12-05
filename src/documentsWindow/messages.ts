// The messages between the Documents panel and the Documents window (TASK-000090, DEC-000042). The backend relays
// them whole (src-tauri/src/documents_window.rs); the page that takes one checks it here first, so a malformed body
// opens nothing. Every path still goes through the backend's registry and path guard when it is read or written.
//
// - `open`: open a file tab here (an Explorer click with the window chosen, a link to a file open in the other place);
// - `view`: open a view here (in the window a file's diff, a commit or a history; in the panel also a decision or a
//   task a link in the window names);
// - `adopt`: a tab handed over ("Move to window" / "Move to panel", or handed back before a project closes) — its
//   unsaved changes come with it;
// - `show`: activate a tab that is open here;
// - `terminals`: (window → main window) show the project's terminals, where the terminal gate is answered
//   (TASK-000117: the window's terminal was refused by the gate).
import type { RootKind } from "../ipc/types";
import * as D from "../state/documents";
import type { OpenOptions, OpenTarget } from "../state/documentsStore";

export type DocMessage =
  | { kind: "open"; path: string; options: OpenOptions }
  | { kind: "view"; view: D.ViewId }
  | { kind: "adopt"; doc: D.Doc }
  | { kind: "show"; id: string }
  | { kind: "terminals" };

/** The longest wire path or id a message carries (bytes of UTF-16, as the backend's limits). */
const MAX_PATH = 4096;
const ROOTS: readonly RootKind[] = ["project", "aiWorkspace", "prompts"];

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown, max = MAX_PATH): v is string =>
  typeof v === "string" && v.length <= max;
const isRoot = (v: unknown): v is RootKind => ROOTS.includes(v as RootKind);
/** A relative wire path: not empty, no leading "/" (the guard checks the rest). */
const isPath = (v: unknown): v is string => isString(v) && v !== "" && !v.startsWith("/");

/** The message for an open target. */
export function openMessage(target: OpenTarget): DocMessage {
  return target.kind === "file"
    ? { kind: "open", path: target.path, options: target.options }
    : { kind: "view", view: target.view };
}

function goTo(v: unknown): D.GoTo | undefined | null {
  if (v === undefined) return undefined;
  if (!isObject(v) || typeof v.line !== "number" || !Number.isInteger(v.line) || v.line < 1)
    return null;
  const range = v.range;
  if (range === undefined) return { line: v.line };
  if (
    !Array.isArray(range) ||
    range.length !== 2 ||
    !range.every((n) => typeof n === "number" && Number.isInteger(n) && n >= 0)
  )
    return null;
  return { line: v.line, range: [range[0] as number, range[1] as number] };
}

function openOptions(v: unknown): OpenOptions | null {
  if (v === undefined) return {};
  if (!isObject(v)) return null;
  const out: OpenOptions = {};
  const goto = goTo(v.goto);
  if (goto === null) return null;
  if (goto) out.goto = goto;
  if (v.mode !== undefined) {
    if (!isString(v.mode, 32)) return null;
    out.mode = v.mode;
  }
  if (v.preview !== undefined) {
    if (typeof v.preview !== "boolean") return null;
    out.preview = v.preview;
  }
  if (v.root !== undefined) {
    if (!isRoot(v.root)) return null;
    out.root = v.root;
  }
  if (v.anchor !== undefined) {
    if (!isString(v.anchor, 1024)) return null;
    out.anchor = v.anchor;
  }
  return out;
}

const isBaseline = (v: unknown) =>
  isObject(v) &&
  typeof v.mtimeNs === "string" &&
  typeof v.size === "number" &&
  typeof v.sha256 === "string";

/** File content as the backend reads it: only the kinds and fields the views use. */
function isContent(v: unknown): boolean {
  if (!isObject(v)) return false;
  switch (v.kind) {
    case "text":
      return (
        typeof v.text === "string" && typeof v.editable === "boolean" && isBaseline(v.baseline)
      );
    case "image":
      return typeof v.mime === "string" && typeof v.size === "number";
    case "tooLarge":
    case "binary":
      return typeof v.size === "number";
    default:
      return false;
  }
}

function isLoad(v: unknown): boolean {
  if (!isObject(v)) return false;
  if (v.status === "loading") return true;
  if (v.status === "error") return typeof v.message === "string";
  return v.status === "loaded" && isContent(v.content);
}

function isSync(v: unknown): boolean {
  if (!isObject(v)) return false;
  if (v.kind === "synced" || v.kind === "reloaded" || v.kind === "deleted") return true;
  return v.kind === "conflict" && isContent(v.disk) && typeof v.viewing === "boolean";
}

/** A tab handed over: checked field by field; its id must be the one its path, root or view gives. */
export function parseDoc(v: unknown): D.Doc | null {
  if (!isObject(v)) return null;
  const { id, kind, path, root, title, mode, scrollTop, text, baseline, goto, preview, tree } = v;
  if (!isString(id) || !isRoot(root) || !isString(title, 1024) || !isString(mode, 32)) return null;
  if (typeof scrollTop !== "number" || !Number.isFinite(scrollTop)) return null;
  if (text !== null && typeof text !== "string") return null;
  if (baseline !== null && !isBaseline(baseline)) return null;
  if (typeof preview !== "boolean" || !isLoad(v.load) || !isSync(v.sync)) return null;
  if (
    tree !== null &&
    !(
      isObject(tree) &&
      typeof tree.all === "boolean" &&
      Array.isArray(tree.flip) &&
      tree.flip.every((f) => typeof f === "string") &&
      typeof tree.top === "number"
    )
  )
    return null;
  const at = goTo(goto ?? undefined);
  if (at === null) return null;
  if (kind === "file") {
    if (!isPath(path) || id !== D.fileDocId(path, root)) return null;
  } else if (kind === "untitled") {
    if (path !== null) return null;
  } else if (kind === "view") {
    const prefix = D.viewTabId("settings").slice(0, -"settings".length);
    const view = id.startsWith(prefix) ? id.slice(prefix.length) : null;
    if (path !== null || view === null || !D.isViewId(view) || !D.isWindowView(view)) return null;
  } else return null;
  const doc = {
    id,
    uid: 0,
    kind,
    path,
    root,
    title,
    mode,
    scrollTop,
    load: v.load,
    loadToken: 0,
    text,
    baseline,
    goto: at ?? null,
    anchor: isString(v.anchor, 1024) ? v.anchor : null,
    sync: v.sync,
    preview,
    tree,
    ...(typeof v.saveError === "string" ? { saveError: v.saveError } : {}),
  } as D.Doc;
  return doc;
}

/** A relayed message, checked; null for anything else. */
export function parseMessage(body: unknown): DocMessage | null {
  if (!isObject(body)) return null;
  switch (body.kind) {
    case "open": {
      const options = openOptions(body.options);
      return isPath(body.path) && options ? { kind: "open", path: body.path, options } : null;
    }
    // Settings is the panel's own tab, never opened by a message; the window takes only its views (`isWindowView`).
    case "view":
      return D.isViewId(body.view) && body.view !== "settings"
        ? { kind: "view", view: body.view }
        : null;
    case "adopt": {
      const doc = parseDoc(body.doc);
      return doc ? { kind: "adopt", doc } : null;
    }
    case "show":
      return isString(body.id) ? { kind: "show", id: body.id } : null;
    case "terminals":
      return { kind: "terminals" };
    default:
      return null;
  }
}

/** Whether an open target goes to the Documents window when the setting says so (DEC-000042 `views`): files, and a
 * file's diff, a commit or a history; never Settings, decisions, tasks, Jira issues or pull requests. */
export const goesToWindow = (t: OpenTarget): boolean => t.kind === "file" || D.isWindowView(t.view);
