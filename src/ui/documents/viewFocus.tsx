// An opening the user asks for carries a request (`focusRequest` in the documents store), and the
// view that shows takes it once. A tab that only comes back carries none.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { useStore } from "zustand";
import { fileDocId, viewTabId, type ViewId } from "../../state/documents";
import type { DocumentsStoreApi, OpenOptions } from "../../state/documentsStore";
import { typingElsewhere } from "./linkQuestion";

interface FocusRequest {
  asked: boolean;
  done(): void;
  root: RefObject<HTMLDivElement | null>;
}

/** Null outside Documents (the Inbox and Tasks windows). */
const ViewFocus = createContext<FocusRequest | null>(null);

/**
 * A view marks its own places with `data-view-place`: "start" (Settings' chosen tab), "page" (what scrolls), "keys" (what
 * has the keys inside a page). The first of them that is there takes the focus. `data-view-scrolls`: scrolls, and holds
 * what has the keys.
 */
const PLACES = ["start", "page", "keys"].map((place) => `[data-view-place="${place}"]`);

export const viewScroller = (root: HTMLElement | null): HTMLElement | null =>
  root?.querySelector<HTMLElement>('[data-view-place="page"], [data-view-scrolls]') ?? null;

function firstTarget(root: HTMLElement | null): HTMLElement | null {
  for (const t of PLACES) {
    const el = root?.querySelector<HTMLElement>(t);
    if (el) return el;
  }
  return root;
}

function focusOn(el: HTMLElement): void {
  if (el.tabIndex < 0 && !el.hasAttribute("tabindex")) el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

/**
 * Holds the focus until the view inside can take it: no key goes to the terminal the user came
 * from.
 */
export function ViewFocusFrame({
  store,
  docId,
  root,
  children,
}: {
  store: DocumentsStoreApi;
  docId: string;
  root: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const asked = useStore(store, (s) => s.focusRequest === docId);
  const request = useMemo(
    () => ({ asked, done: () => store.getState().focusDone(), root }),
    [asked, store, root],
  );
  useLayoutEffect(() => {
    const el = root.current;
    if (asked && el && !el.contains(document.activeElement)) focusOn(el);
  }, [asked, root]);
  return (
    // Focusable only while it has the focus. A focusable element without a role is one long text to
    // WebKitGTK, and a screen reader that asks for the style at its end ends the web process.
    <div
      className="documents__view"
      ref={root}
      onBlur={(e) => {
        const el = e.currentTarget;
        if (e.target === el && document.activeElement !== el) el.removeAttribute("tabindex");
      }}
    >
      <ViewFocus.Provider value={request}>{children}</ViewFocus.Provider>
    </div>
  );
}

/**
 * `shown`: what the view shows, null until it can take the focus. Without a `target`, what scrolls
 * in it. Outside Documents there are no requests: the view takes the focus when it first shows,
 * unless the user types somewhere else.
 */
export function useViewFocus(shown: string | null, target?: () => HTMLElement | null): void {
  const request = useContext(ViewFocus);
  const first = useRef<string | null>(null);
  useEffect(() => {
    if (shown === null || (request ? !request.asked : first.current === shown)) return;
    const el = target ? target() : firstTarget(request?.root.current ?? null);
    if (!el) return;
    first.current = shown;
    request?.done();
    if (typingElsewhere(request?.root.current ?? el)) return;
    focusOn(el);
  });
}

/** From a view: what had the focus goes away with it. */
export function showView(store: DocumentsStoreApi, view: ViewId, keep = true): void {
  store.getState().openView(view, false, !keep);
  store.getState().requestFocus(viewTabId(view));
}
export function showFile(store: DocumentsStoreApi, path: string, options: OpenOptions): void {
  store.getState().open(path, options);
  store.getState().requestFocus(fileDocId(path, options.root));
}

/** For a view without anything of its own to wait for. */
export function TakesFocus() {
  useViewFocus("");
  return null;
}
