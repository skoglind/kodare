// The keyboard focus is kept per project, and the active project gets it back once at the start.
import { EditorView } from "@codemirror/view";
import type { StoreApi } from "zustand/vanilla";
import { keep, oneOf, readKept } from "../state/keptView";
import { modalOpen } from "./Dialog";
import { focusTerminal } from "./focusReturn";
import { focusPanel, panelElement, panelOf, type PanelId } from "./panelFocus";

type Place = PanelId | "tree" | "editor";
const KEY = "focus";
const isPlace = oneOf<Place>("explorer", "claude", "personal", "documents", "tree", "editor");
/** Inside a panel, told apart as they take keys of their own. */
const INNER = {
  tree: { panel: "explorer", selector: '[role="tree"]' },
  editor: { panel: "documents", selector: ".cm-content" },
} as const;

/** ms; a terminal or an editor that has not come by then is not waited for. */
const WAIT_MS = 10_000;
const TRY_MS = 50;

function placeOf(projectId: string, el: Element): Place | null {
  const panel = panelOf(projectId, el);
  const inner = (["tree", "editor"] as const).find(
    (p) => INNER[p].panel === panel && el.matches(INNER[p].selector),
  );
  return inner ?? panel;
}

function focusPlace(projectId: string, place: Place): boolean {
  // The pane itself takes the focus before its input is there: that is not enough.
  if (place === "claude" || place === "personal") return focusTerminal(projectId, place);
  if (place !== "tree" && place !== "editor") return focusPanel(projectId, place);
  const { panel, selector } = INNER[place];
  const all = panelElement(projectId, panel)?.querySelectorAll<HTMLElement>(selector) ?? [];
  const el = [...all].find((e) => !e.closest("[hidden]"));
  // The browser puts its cursor at the start of the text when it gives an editor the focus; the editor's own puts it back
  // at once. On a busy computer the user's place was lost otherwise.
  if (el && place === "editor") EditorView.findFromDOM(el)?.focus();
  // Else the browser scrolls to the start, away from where the user was.
  else el?.focus({ preventScroll: true });
  return !!el && document.activeElement === el;
}

/** To where it was in a project that is shown again, once that is drawn. */
export function returnFocus(projectId: string): void {
  setTimeout(() => {
    const place = readKept(projectId, KEY, isPlace);
    if (place && !modalOpen()) focusPlace(projectId, place);
  }, 0);
}

/** `ready`: the projects of the last session are open and the active one is chosen. */
export function followFocus(
  store: StoreApi<{ activeId: string | null }>,
  ready: Promise<unknown>,
): () => void {
  // What the page itself focuses while it starts is not where the user was.
  let starting = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const acts = ["pointerdown", "keydown"] as const;
  const done = () => {
    starting = false;
    clearTimeout(timer);
    for (const act of acts) document.removeEventListener(act, done, { capture: true });
  };
  for (const act of acts) document.addEventListener(act, done, { capture: true });

  const onFocusIn = (e: FocusEvent) => {
    if (starting || !(e.target instanceof Element)) return;
    const projectId = e.target.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    const place = projectId ? placeOf(projectId, e.target) : null;
    if (projectId && place) keep(projectId, KEY, place);
  };
  document.addEventListener("focusin", onFocusIn);

  void ready
    .catch(() => undefined)
    .then(() => {
      const projectId = store.getState().activeId;
      const place = projectId ? readKept(projectId, KEY, isPlace) : null;
      if (!projectId || !place) return done();
      let left = WAIT_MS / TRY_MS;
      const attempt = () => {
        if (!starting) return;
        const over = store.getState().activeId !== projectId || left-- <= 0;
        if (over || (!modalOpen() && focusPlace(projectId, place))) return done();
        timer = setTimeout(attempt, TRY_MS);
      };
      attempt();
    });
  return () => {
    done();
    document.removeEventListener("focusin", onFocusIn);
  };
}
