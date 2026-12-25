// Keeps one document in one place, the panel or the Documents window.
import type { Ipc } from "../ipc/commands";
import { toIpcError } from "../ipc/errors";
import { ROOT_KINDS, type DocumentsMainEvent, type RootKind, type WindowTab } from "../ipc/types";
import * as D from "../state/documents";
import { isRecord, touchView } from "../state/keptView";
import { plausiblePath } from "../state/paths";
import { targetId, type DocumentsStoreApi, type OpenTarget } from "../state/documentsStore";
import { draftKey, NOTHING_KEPT, type DraftKeeper } from "../state/drafts";
import type { DiffPlace } from "../state/diffComment";
import type { NoticeLevel } from "../state/notices";
import { shownBaseName } from "../state/wirePath";
import { goesToWindow, openMessage, parseDoc, parseMessage, type DocMessage } from "./messages";
import { createWindowPictures, type WindowPictures } from "./pictures";

interface DocumentsWindowLinkDeps {
  ipc: Pick<
    Ipc,
    | "documentsWindowOpen"
    | "documentsWindowSend"
    | "documentsWindowPanelTabs"
    | "documentsWindowMainListen"
    | "documentsWindowReturn"
    | "fsStat"
  >;
  documents(projectId: string): DocumentsStoreApi | undefined;
  drafts(projectId: string): DraftKeeper | undefined;
  showPanel(projectId: string): void;
  windowFilesChanged(projectId: string): void;
  commentDiff?(projectId: string, place: DiffPlace): void;
  notify(text: string, level?: NoticeLevel): void;
}

export interface DocumentsWindowLink {
  start(): Promise<void>;
  /** Nothing is sent: callers leave the panel hidden when the window takes it. */
  takes(projectId: string, target: OpenTarget): boolean;
  /** True when the window takes the open (it is sent there). */
  route(projectId: string, target: OpenTarget): boolean;
  pathMoved(projectId: string, from: string, to: string, root: RootKind): void;
  open(): void;
  moveToWindow(projectId: string, id: string): Promise<void>;
  inWindow(projectId: string, id: string): boolean;
  windowFiles(projectId: string, root: RootKind): string[];
  reportPanel(projectId: string, docs: readonly D.Doc[]): void;
  /** The window shows the pictures open in it with their verdicts, and what is said there is done by `reviews`. */
  followPictures: WindowPictures["follow"];
  /** Never rejects. Resolves to what the window still holds, or may hold when it did not answer. */
  takeBack(projectIds: readonly string[]): Promise<LeftInWindow[]>;
  /** For project.json: undefined when it has none. */
  savedTabs(projectId: string): readonly SavedTab[] | undefined;
  /** Untrusted. They open in the window when it opens, now or later in the session. */
  restoreTabs(projectId: string, saved: unknown): void;
  /** The project closed: the user has answered about what the window held of it. */
  forget(projectId: string): void;
}

interface LeftInWindow {
  projectId: string;
  id: string;
  title: string;
}

interface SavedTab {
  /** Its document id, or `view:` and the view. */
  id: string;
  path?: string;
  root?: RootKind;
  mode?: string;
  active?: true;
}

/** Within what the backend keeps for a window that does not listen yet. */
const MAX_SAVED = 30;
const RETRY_MS = 1000;

const titleOf = (t: WindowTab): string =>
  t.path !== null ? shownBaseName(t.path) : D.untitledTitle(t.id) || "a document";

/** Null when it is not a tab the window may hold. */
function openSaved(t: unknown): { id: string; message: DocMessage; active: boolean } | null {
  if (!isRecord(t)) return null;
  const active = t.active === true;
  const message = parseMessage(
    typeof t.path === "string"
      ? { kind: "open", path: t.path, options: { mode: t.mode, root: t.root } }
      : { kind: "view", view: typeof t.id === "string" ? t.id.slice(D.VIEW_PREFIX.length) : "" },
  );
  if (message?.kind === "open" && plausiblePath(message.path))
    return { id: D.fileDocId(message.path, message.options.root), message, active };
  if (message?.kind === "view" && D.isWindowView(message.view))
    return { id: D.viewTabId(message.view), message, active };
  return null;
}

export function createDocumentsWindowLink(deps: DocumentsWindowLinkDeps): DocumentsWindowLink {
  const { ipc, notify } = deps;
  const windowTabs = new Map<string, readonly WindowTab[]>();
  /** Sent to the window, whose own list does not have them yet: it may still be starting. */
  const arriving = new Map<string, { tab: WindowTab; arrived(): void }[]>();
  const tabsOf = (projectId: string): readonly WindowTab[] => [
    ...(windowTabs.get(projectId) ?? []),
    ...(arriving.get(projectId) ?? []).map((a) => a.tab),
  ];
  const settleArriving = (projectId: string) => {
    for (const a of arriving.get(projectId) ?? []) a.arrived();
    arriving.delete(projectId);
  };
  const adopt = (projectId: string, store: DocumentsStoreApi, doc: D.Doc) => {
    store.getState().adopt(doc);
    void deps.drafts(projectId)?.flush();
  };
  const reported = new Map<string, string>();
  let windowOpen = false;
  /** From the earlier session, until the window is open. */
  const waiting = new Map<string, readonly unknown[]>();

  const bringTabs = async (projectId: string, retry = true) => {
    const saved = waiting.get(projectId);
    if (!windowOpen || !saved) return;
    waiting.delete(projectId);
    const tabs = saved.flatMap((t) => openSaved(t) ?? []);
    const held = (id: string) =>
      tabsOf(projectId).some((t) => t.id === id) ||
      deps
        .documents(projectId)
        ?.getState()
        .docs.some((d) => d.id === id);
    const there = await Promise.all(
      tabs.map(async ({ id, message }) => {
        if (held(id)) return false;
        if (message.kind !== "open") return true;
        const root = message.options.root ?? "project";
        return ipc.fsStat(projectId, message.path, root).then(
          (s) => s.kind === "file",
          () => false,
        );
      }),
    );
    const shown = tabs.filter((_, i) => there[i]);
    const active = shown.find((t) => t.active);
    try {
      for (const { message } of shown) await send(projectId, message, false);
      if (active) await send(projectId, { kind: "show", id: active.id }, false);
    } catch {
      // The backend learns of the projects of the start at about the same time.
      if (!retry) return;
      waiting.set(projectId, saved);
      setTimeout(() => void bringTabs(projectId, false), RETRY_MS);
    }
  };

  const files = (tabs: readonly WindowTab[] | undefined, root: RootKind) =>
    (tabs ?? []).flatMap((t) => (t.path !== null && t.root === root ? [t.path] : []));

  const pictures = createWindowPictures({
    open: (projectId) => files(windowTabs.get(projectId), "project"),
    active: (projectId) =>
      files(
        windowTabs.get(projectId)?.filter((t) => t.active),
        "project",
      )[0] ?? null,
    tell: (projectId, message) => ipc.documentsWindowSend(projectId, message, null),
  });

  let handedBack: { token: string; undo(): void } | null = null;
  const takeOver = async (projectId: string, token: string, incoming: readonly D.Doc[]) => {
    const store = deps.documents(projectId);
    const keeper = deps.drafts(projectId);
    let off = false;
    let taken = false;
    if (store && keeper) {
      const find = (id: string) => store.getState().docs.find((d) => d.id === id);
      const here = incoming.map((doc) => {
        const before = find(doc.id);
        const id = store.getState().adopt(doc);
        return { id, text: D.currentText(doc), replaced: id === before?.id ? before : null };
      });
      const undo = () => {
        off = true;
        store.getState().flushEdits();
        for (const { id, text, replaced } of here) {
          const now = find(id);
          // Typed in here meanwhile: both places keep theirs.
          if (!now || D.currentText(now) !== text) continue;
          store.getState().release(id);
          if (replaced?.kind === "file" && replaced.path !== null)
            store.getState().open(replaced.path, {
              root: replaced.root,
              mode: replaced.mode,
              here: true,
            });
        }
      };
      handedBack = { token, undo };
      const { documents } = await keeper.keep().catch(() => NOTHING_KEPT);
      // Its sender has given up and may have closed: an answer would open the window again.
      if (off) return;
      taken = here.every(({ id }) => documents.has(id));
      if (taken) deps.showPanel(projectId);
      else undo();
    }
    await send(projectId, { kind: "handedBack", token, taken }, false).catch(() => undefined);
  };

  const take = (projectId: string, message: DocMessage) => {
    if (message.kind === "handBack") {
      void takeOver(projectId, message.token, message.docs);
      return;
    }
    if (message.kind === "handBackOff") {
      if (handedBack?.token === message.token) handedBack.undo();
      return;
    }
    if (
      message.kind === "reviewPicture" ||
      message.kind === "trashPicture" ||
      message.kind === "pictureComment"
    ) {
      pictures.take(projectId, message);
      return;
    }
    const store = deps.documents(projectId);
    if (!store) return;
    if (message.kind === "commentDiff") {
      deps.commentDiff?.(projectId, message.place);
      return;
    }
    const s = store.getState();
    deps.showPanel(projectId);
    switch (message.kind) {
      case "open":
        s.open(message.path, { ...message.options, here: true });
        break;
      case "view":
        s.openView(message.view, true, message.preview);
        break;
      case "adopt":
        adopt(projectId, store, message.doc);
        break;
      case "show":
        s.activate(message.id);
        s.requestFocus(message.id);
        break;
      case "moved":
      case "handedBack":
      case "pictures":
      case "pictureDone":
        break;
    }
  };

  /** Its page ended with unsaved text: a close would have asked first. */
  const pageEnded = async () => {
    // All at once: the window's emptied tab lists follow this event.
    const held = [...new Set([...windowTabs.keys(), ...arriving.keys()])].map((projectId) => ({
      projectId,
      unsaved: tabsOf(projectId).filter((t) => t.unsaved),
    }));
    arriving.clear();
    const lost: string[] = [];
    let offered = false;
    for (const { projectId, unsaved } of held) {
      if (unsaved.length === 0) continue;
      const keys = unsaved.flatMap((t) => t.draft ?? []);
      const keeper = deps.drafts(projectId);
      const found: string[] | null = keeper ? await keeper.offer(keys) : [];
      // They could not be read, which has been said: whether they are lost is not known.
      if (found === null) continue;
      offered ||= found.length > 0;
      lost.push(
        ...unsaved.filter((t) => t.draft === null || !found.includes(t.draft)).map(titleOf),
      );
    }
    if (offered)
      notify(
        "The Documents window stopped. Its unsaved text can be restored here, except perhaps the last seconds.",
      );
    if (lost.length > 0)
      notify(
        `The Documents window stopped. Its unsaved changes are lost: ${lost.join(", ")}`,
        "error",
      );
  };

  const onEvent = (event: DocumentsMainEvent) => {
    if (event.kind === "open") {
      windowOpen = event.open;
      if (!event.open) void pageEnded();
      for (const projectId of [...waiting.keys()]) void bringTabs(projectId);
      return;
    }
    if (event.kind === "tabs") {
      const before = windowTabs.get(event.projectId);
      if (event.tabs.length > 0) {
        windowTabs.set(event.projectId, event.tabs);
        settleArriving(event.projectId);
      } else windowTabs.delete(event.projectId);
      const changed = ROOT_KINDS.some(
        (root) => files(before, root).join("\0") !== files(event.tabs, root).join("\0"),
      );
      if (changed) deps.windowFilesChanged(event.projectId);
      pictures.tabsChanged(event.projectId);
      touchView(event.projectId);
      return;
    }
    const message = parseMessage(event.body);
    if (message) take(event.projectId, message);
  };

  const takes = (projectId: string, target: OpenTarget): boolean => {
    const id = targetId(target);
    if (tabsOf(projectId).some((t) => t.id === id)) return true;
    if (
      deps
        .documents(projectId)
        ?.getState()
        .docs.some((d) => d.id === id)
    )
      return false;
    return windowOpen && goesToWindow(target);
  };

  const send = (projectId: string, message: DocMessage, focus: boolean) =>
    ipc.documentsWindowSend(projectId, message, focus);

  return {
    start: () => ipc.documentsWindowMainListen(onEvent),
    takes,
    route(projectId, target) {
      if (!takes(projectId, target)) return false;
      const preview = target.kind === "file" ? target.options.preview : target.preview;
      send(projectId, openMessage(target), !preview).catch((e: unknown) => {
        notify(`Could not open it in the Documents window: ${toIpcError(e).message}`);
        const s = deps.documents(projectId)?.getState();
        if (target.kind === "file") s?.open(target.path, { ...target.options, here: true });
        else s?.openView(target.view, true, target.preview);
      });
      return true;
    },
    pathMoved(projectId, from, to, root) {
      if (tabsOf(projectId).length === 0) return;
      send(projectId, { kind: "moved", from, to, root }, false).catch((e: unknown) =>
        notify(
          `The Documents window did not get the rename of ${from}: ${toIpcError(e).message}`,
          "error",
        ),
      );
    },
    open() {
      ipc
        .documentsWindowOpen()
        .catch((e: unknown) =>
          notify(`Could not open the Documents window: ${toIpcError(e).message}`),
        );
    },
    async moveToWindow(projectId, id) {
      const store = deps.documents(projectId);
      const doc = store?.getState().handOver(id);
      if (!store || !doc) return;
      const moving = {
        tab: {
          id: doc.id,
          path: doc.kind === "file" ? doc.path : null,
          root: doc.root,
          unsaved: D.holdsUnsaved(doc),
          mode: doc.mode,
          active: false,
          draft: draftKey(doc),
        },
        arrived: deps.drafts(projectId)?.handOver(id) ?? (() => undefined),
      };
      arriving.set(projectId, [...(arriving.get(projectId) ?? []), moving]);
      // It leaves at once, so nothing is typed into a tab on its way out; a failed send brings it
      // back.
      store.getState().release(id);
      try {
        await send(projectId, { kind: "adopt", doc }, true);
      } catch (e) {
        const rest = (arriving.get(projectId) ?? []).filter((a) => a !== moving);
        if (rest.length > 0) arriving.set(projectId, rest);
        else arriving.delete(projectId);
        adopt(projectId, store, doc);
        notify(`Could not move ${doc.title} to the Documents window: ${toIpcError(e).message}`);
      }
    },
    inWindow: (projectId, id) => tabsOf(projectId).some((t) => t.id === id),
    windowFiles: (projectId, root) => files(tabsOf(projectId), root),
    reportPanel(projectId, docs) {
      const ids = docs.map((d) => d.id);
      const key = ids.join("\0");
      if (reported.get(projectId) === key) return;
      reported.set(projectId, key);
      ipc.documentsWindowPanelTabs(projectId, ids).catch(() => reported.delete(projectId));
    },
    followPictures: pictures.follow,
    savedTabs(projectId) {
      const tabs = windowTabs.get(projectId);
      if (!tabs) return waiting.get(projectId) as readonly SavedTab[] | undefined;
      return tabs
        .filter((t) => t.path !== null || t.id.startsWith(D.VIEW_PREFIX))
        .slice(0, MAX_SAVED)
        .map((t) => ({
          id: t.id,
          ...(t.path !== null ? { path: t.path, root: t.root, mode: t.mode } : {}),
          ...(t.active ? { active: true as const } : {}),
        }));
    },
    restoreTabs(projectId, saved) {
      if (!Array.isArray(saved)) return;
      const tabs = saved.slice(0, MAX_SAVED).filter((t) => openSaved(t) !== null);
      if (tabs.length === 0) return;
      waiting.set(projectId, tabs);
      void bringTabs(projectId);
    },
    async takeBack(projectIds) {
      let returned: unknown[];
      try {
        returned = await ipc.documentsWindowReturn([...projectIds]);
      } catch {
        return projectIds.flatMap((projectId) =>
          tabsOf(projectId)
            .filter((t) => t.unsaved)
            .map((t) => ({ projectId, id: t.id, title: titleOf(t) })),
        );
      }
      const left: LeftInWindow[] = [];
      for (const item of returned) {
        const { projectId, doc, kept } = isRecord(item) ? item : {};
        const parsed = parseDoc(doc);
        const store = typeof projectId === "string" ? deps.documents(projectId) : undefined;
        if (parsed && store) adopt(projectId as string, store, parsed);
        else {
          const title = typeof kept === "string" ? kept : "a document that could not be read";
          left.push({
            projectId: typeof projectId === "string" ? projectId : (projectIds[0] ?? ""),
            id: title,
            title,
          });
        }
      }
      projectIds.forEach(settleArriving);
      return left;
    },
    forget(projectId) {
      for (const held of [windowTabs, arriving, reported, waiting]) held.delete(projectId);
    },
  };
}
