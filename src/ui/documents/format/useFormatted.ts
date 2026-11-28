// The formatted text of a JavaScript View (REQ-DOC-22): formatted in the worker. The first time a tab shows a text it
// is formatted at once; later changes (edits, reloads) 300 ms after the last one, the previous result staying shown
// with a "Formatting…" note meanwhile. Each tab's last result is kept while Kodare runs, so coming back to a tab shows
// it at once (F-T-M4-13-01, -05). A request the tab no longer needs is dropped before it runs (F-T-M4-13-02).
import { useEffect, useState } from "react";
import { DROPPED, type FormatJs } from "./formatter";
import { tabView } from "../viewState";

export type Formatted =
  | { status: "idle" }
  | { status: "pending"; previous: string | null }
  | { status: "ok"; text: string }
  | { status: "error"; message: string; line: number | null };

export const FORMAT_DEBOUNCE_MS = 300;

// Kept per tab in the view-state registry (viewState.ts): the last result, the formatted View's scroll position
// (its lines are not the file's, so it is kept apart) and "As written".
/** `text` of tab `key` (its editor key) in project `projectId` formatted, or null to format nothing. */
export function useFormatted(
  projectId: string,
  key: string,
  text: string | null,
  format: FormatJs | undefined,
): Formatted {
  const [state, setState] = useState<Formatted>(() => {
    const last = tabView(projectId, key).formatted;
    return last && last.source === text ? last.state : { status: "idle" };
  });
  useEffect(() => {
    if (text === null || !format) {
      setState({ status: "idle" });
      return;
    }
    const view = tabView(projectId, key);
    const last = view.formatted;
    if (last?.source === text && last.state.status !== "pending") {
      setState(last.state);
      return;
    }
    const abort = new AbortController();
    const previous =
      last?.state.status === "ok"
        ? last.state.text
        : last?.state.status === "pending"
          ? last.state.previous
          : null;
    setState({ status: "pending", previous });
    const run = () =>
      void format(text, abort.signal).then((r) => {
        if (abort.signal.aborted || r === DROPPED) return;
        const next: Formatted = r.ok
          ? { status: "ok", text: r.text }
          : { status: "error", message: r.message, line: r.line };
        view.formatted = { source: text, state: next };
        setState(next);
      });
    // The first text of a tab at once; changes after a pause.
    const timer = setTimeout(run, previous === null ? 0 : FORMAT_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [projectId, key, text, format]);
  return state;
}
