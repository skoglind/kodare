// Documents mounts only the active tab: what a remote document must not lose lives in `remoteView`
// (viewState.ts).
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
  type UIEvent,
} from "react";
import { toIpcError } from "../../ipc/errors";
import { formText, setFormText } from "../../state/formTexts";
import { touchView } from "../../state/keptView";
import { remoteView, viewsOf, type RemoteView, type SendState } from "../../state/viewState";
import { useFormText } from "../useFormText";

const NOT_SENDING: SendState = { sending: false, status: null, uncertain: false };
const NOT_KNOWN: SendState = {
  sending: false,
  status: { kind: "unknown", message: "Kodare closed before it knew if this was published" },
  uncertain: true,
};
const boxName = (view: RemoteView, box: string) => `${view.key}\n${box}`;
/** Kept with the text: no result was seen, so it may be published already. */
const sentName = (view: RemoteView, box: string) => `${boxName(view, box)}\nsent`;

const subscriber = (view: RemoteView) => (listener: () => void) => {
  view.listeners.add(listener);
  return () => void view.listeners.delete(listener);
};
const notify = (view: RemoteView) => view.listeners.forEach((l) => l());

export function useKeptDraft(view: RemoteView, box: string): [string, (text: string) => void] {
  return useFormText(view.projectId, boxName(view, box));
}

/**
 * A box mounted anew after a tab switch sees a publish still running, whichever mounted box started
 * it.
 */
export function useKeptSend(
  view: RemoteView,
  box: string,
): [SendState, (patch: Partial<SendState>) => void] {
  const read = useCallback(
    () =>
      view.sends.get(box) ??
      (formText(view.projectId, sentName(view, box)) === "" ? NOT_SENDING : NOT_KNOWN),
    [view, box],
  );
  const state = useSyncExternalStore(subscriber(view), read);
  const patch = useCallback(
    (next: Partial<SendState>) => {
      const now = { ...read(), ...next };
      view.sends.set(box, now);
      setFormText(view.projectId, sentName(view, box), now.sending || now.uncertain ? "1" : "");
      notify(view);
    },
    [view, box, read],
  );
  return [state, patch];
}

/** Restored when `ready` turns true (the content is there). */
export function useKeptScroll(
  projectId: string,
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
      touchView(projectId);
    },
    [view, projectId],
  );
  return { ref, onScroll };
}

type RemoteState<R> =
  { kind: "loading" } | { kind: "error"; message: string } | { kind: "result"; result: R };

/**
 * A failed refresh keeps the result with `stale` set; a page held from the last session waits for
 * `release()`. `read` must be stable between renders: a change reads again.
 */
export function useRemoteDocument<R>({
  projectId,
  heldKey,
  enabled,
  read,
  onResult,
  trusted = false,
}: {
  projectId: string;
  heldKey: string;
  enabled: boolean;
  read(): Promise<R>;
  onResult(result: R): void;
  /** The project's restored pages load without a click. */
  trusted?: boolean;
}) {
  const kept = remoteView(projectId, heldKey);
  const [state, setState] = useState<RemoteState<R>>(() =>
    kept.result ? { kind: "result", result: kept.result as R } : { kind: "loading" },
  );
  const [stale, setStale] = useState<string | null>(null);
  const [waits, setHeld] = useState(() => viewsOf(projectId).heldPages.has(heldKey));
  const held = waits && !trusted;
  const [reads, setReads] = useState(0);
  const [ended, setEnded] = useState(-1);
  const [readAt, setReadAt] = useState<number | null>(() => kept.readAt ?? null);
  // Whoever asks (also a view unmounted since a publish began), the mounted views read again.
  const refresh = useCallback(() => kept.refreshers.forEach((r) => r()), [kept]);
  useEffect(() => {
    const own = () => setReads((n) => n + 1);
    kept.refreshers.add(own);
    return () => void kept.refreshers.delete(own);
  }, [kept]);
  const release = useCallback(() => {
    viewsOf(projectId).heldPages.delete(heldKey);
    setHeld(false);
  }, [projectId, heldKey]);
  const resultHandler = useRef(onResult);
  resultHandler.current = onResult;
  useEffect(() => {
    if (!enabled || held) return;
    let live = true;
    const number = reads;
    read().then(
      (result) => {
        if (!live) return;
        kept.result = result;
        kept.readAt = Date.now();
        resultHandler.current(result);
        setReadAt(kept.readAt);
        setEnded(number);
        setStale(null);
        setState({ kind: "result", result });
      },
      (e: unknown) => {
        if (!live) return;
        const message = toIpcError(e).message;
        setEnded(number);
        if (kept.result) setStale(message);
        else setState({ kind: "error", message });
      },
    );
    return () => {
      live = false;
    };
  }, [enabled, read, reads, held, kept]);
  const scroll = useKeptScroll(projectId, kept, state.kind === "result");
  return { kept, state, stale, held, release, refresh, readAt, reading: ended !== reads, scroll };
}
