// Remote documents keep their state across tab switches (T-INV-06, WA-15): Documents mounts only the active tab, so a
// pull request or a Jira issue used to be fetched again on every return, scrolled to the top, with the reply being
// written gone. The last result, the scroll position and unpublished texts live in `remoteView` (viewState.ts).
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
} from "react";
import type { RemoteView } from "./viewState";

/** A text box's text kept in `view` under `box`; emptied (published or cleared), it is forgotten. */
export function useKeptDraft(view: RemoteView, box: string): [string, (text: string) => void] {
  const [text, setText] = useState(() => view.drafts.get(box) ?? "");
  const set = useCallback(
    (next: string) => {
      if (next === "") view.drafts.delete(box);
      else view.drafts.set(box, next);
      setText(next);
    },
    [view, box],
  );
  return [text, set];
}

/**
 * The scroll position of the element `ref` points at, kept in `view`: restored when `ready` turns true (the content
 * is there), recorded as it scrolls.
 */
export function useKeptScroll(
  view: RemoteView,
  ready: boolean,
): { ref: RefObject<HTMLDivElement | null>; onScroll(e: UIEvent<HTMLElement>): void } {
  const ref = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (ready && ref.current && view.scroll) ref.current.scrollTop = view.scroll;
  }, [ready, view]);
  const onScroll = useCallback(
    (e: UIEvent<HTMLElement>) => {
      view.scroll = e.currentTarget.scrollTop;
    },
    [view],
  );
  return { ref, onScroll };
}
