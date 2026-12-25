// The backend relays these messages whole: the page that takes one checks it here first. Paths
// still go through the backend's path guard.
import { ROOT_KINDS, type Picture, type PictureVerdict, type RootKind } from "../ipc/types";
import * as D from "../state/documents";
import { parsePlace, type DiffPlace } from "../state/diffComment";
import type { OpenOptions, OpenTarget } from "../state/documentsStore";

export type DocMessage =
  | { kind: "open"; path: string; options: OpenOptions }
  | { kind: "view"; view: D.ViewId; preview?: true }
  | { kind: "adopt"; doc: D.Doc }
  | { kind: "show"; id: string }
  | { kind: "moved"; from: string; to: string; root: RootKind }
  /**
   * To the main window: take these over, and answer `handedBack` once their drafts are written. The
   * sender keeps its own until then.
   */
  | { kind: "handBack"; token: string; docs: D.Doc[] }
  /** The sender waits no more and keeps them. */
  | { kind: "handBackOff"; token: string }
  | { kind: "handedBack"; token: string; taken: boolean }
  /** To the main window, which asks for the comment and has Claude Code. */
  | { kind: "commentDiff"; place: DiffPlace }
  /** To the main window, which stores it, tells Claude Code and answers `pictureDone`. */
  | {
      kind: "reviewPicture";
      token: string;
      picture: Pick<Picture, "path" | "savedAt">;
      verdict: PictureVerdict | null;
      comment: string;
    }
  /** To the main window, which keeps what is being written on a picture. */
  | ({ kind: "pictureComment" } & PictureComment)
  /** To the main window, which answers `pictureDone`. */
  | { kind: "trashPicture"; token: string; path: string }
  /** `error`: why it was not done. */
  | { kind: "pictureDone"; token: string; error: string | null }
  /**
   * To the window: those open in it. `pasted`: the one whose comment field gets the cursor. `comments`: begun ones, of the
   * pictures that were not open in it before.
   */
  | {
      kind: "pictures";
      pictures: Picture[];
      pasted: string | null;
      comments: PictureComment[];
    };

interface PictureComment {
  path: string;
  /** Empty: none is being written. */
  text: string;
}

/** In UTF-16 units. */
const MAX_PATH = 4096;

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isString = (v: unknown, max = MAX_PATH): v is string =>
  typeof v === "string" && v.length <= max;
const isRoot = (v: unknown): v is RootKind => (ROOT_KINDS as readonly unknown[]).includes(v);
/** The path guard checks the rest. */
const isPath = (v: unknown): v is string => isString(v) && v !== "" && !v.startsWith("/");

export function openMessage(target: OpenTarget): DocMessage {
  return target.kind === "file"
    ? { kind: "open", path: target.path, options: target.options }
    : { kind: "view", view: target.view, ...(target.preview ? { preview: true } : {}) };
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
  return v.kind === "conflict" && isContent(v.disk);
}

/** Checked field by field; its id must be the one its path, root or view gives. */
export function parseDoc(v: unknown): D.Doc | null {
  if (!isObject(v)) return null;
  const { id, kind, path, root, title, mode, scrollTop, text, goto, preview, tree } = v;
  if (!isString(id) || !isRoot(root) || !isString(title, 1024) || !isString(mode, 32)) return null;
  if (typeof scrollTop !== "number" || !Number.isFinite(scrollTop)) return null;
  if (text !== null && typeof text !== "string") return null;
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
    goto: at ?? null,
    anchor: isString(v.anchor, 1024) ? v.anchor : null,
    sync: v.sync,
    preview,
    tree,
    ...(typeof v.saveError === "string" ? { saveError: v.saveError } : {}),
  } as D.Doc;
  return doc;
}

const isVerdict = (v: unknown): v is PictureVerdict =>
  v === "approved" || v === "rejected" || v === "sent";

const isPictureVersion = (v: unknown): v is Pick<Picture, "path" | "savedAt"> =>
  isObject(v) && isPath(v.path) && Number.isInteger(v.savedAt);

const isPicture = (v: unknown): v is Picture =>
  isObject(v) &&
  typeof v.size === "number" &&
  typeof v.kept === "boolean" &&
  (v.review === null ||
    (isObject(v.review) &&
      isVerdict(v.review.verdict) &&
      isString(v.review.comment) &&
      Number.isInteger(v.review.version))) &&
  isPictureVersion(v);

const isPictureComment = (v: unknown): v is PictureComment =>
  isObject(v) && isPath(v.path) && isString(v.text);

export function parseMessage(body: unknown): DocMessage | null {
  if (!isObject(body)) return null;
  switch (body.kind) {
    case "open": {
      const options = openOptions(body.options);
      return isPath(body.path) && options ? { kind: "open", path: body.path, options } : null;
    }
    // Settings is never opened by a message; the window takes only its own views.
    case "view":
      return D.isViewId(body.view) &&
        body.view !== "settings" &&
        (body.preview === undefined || body.preview === true)
        ? { kind: "view", view: body.view, ...(body.preview ? { preview: true } : {}) }
        : null;
    case "adopt": {
      const doc = parseDoc(body.doc);
      return doc ? { kind: "adopt", doc } : null;
    }
    case "show":
      return isString(body.id) ? { kind: "show", id: body.id } : null;
    case "moved":
      return isPath(body.from) && isPath(body.to) && isRoot(body.root)
        ? { kind: "moved", from: body.from, to: body.to, root: body.root }
        : null;
    case "handBack": {
      const docs = Array.isArray(body.docs) ? body.docs.map(parseDoc) : [null];
      return isString(body.token, 64) && docs.every((d) => d !== null)
        ? { kind: "handBack", token: body.token, docs }
        : null;
    }
    case "handBackOff":
      return isString(body.token, 64) ? { kind: "handBackOff", token: body.token } : null;
    case "handedBack":
      return isString(body.token, 64) && typeof body.taken === "boolean"
        ? { kind: "handedBack", token: body.token, taken: body.taken }
        : null;
    case "commentDiff": {
      const place = parsePlace(body.place);
      return place && { kind: "commentDiff", place };
    }
    case "reviewPicture": {
      const { token, picture, verdict, comment } = body;
      return isString(token, 64) &&
        isPictureVersion(picture) &&
        (verdict === null || isVerdict(verdict)) &&
        isString(comment)
        ? {
            kind: "reviewPicture",
            token,
            picture: { path: picture.path, savedAt: picture.savedAt },
            verdict,
            comment,
          }
        : null;
    }
    case "pictureComment":
      return isPictureComment(body)
        ? { kind: "pictureComment", path: body.path, text: body.text }
        : null;
    case "trashPicture":
      return isString(body.token, 64) && isPath(body.path)
        ? { kind: "trashPicture", token: body.token, path: body.path }
        : null;
    case "pictureDone":
      return isString(body.token, 64) && (body.error === null || typeof body.error === "string")
        ? { kind: "pictureDone", token: body.token, error: body.error }
        : null;
    case "pictures":
      return Array.isArray(body.pictures) &&
        body.pictures.every(isPicture) &&
        (body.pasted === null || isPath(body.pasted)) &&
        Array.isArray(body.comments) &&
        body.comments.every(isPictureComment)
        ? {
            kind: "pictures",
            pictures: body.pictures,
            pasted: body.pasted,
            comments: body.comments,
          }
        : null;
    default:
      return null;
  }
}

export const goesToWindow = (t: OpenTarget): boolean => t.kind === "file" || D.isWindowView(t.view);
