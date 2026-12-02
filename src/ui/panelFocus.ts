// Moving the keyboard focus between a project's panels (T-INV-56, UX-01, D-198): F6 / Shift+F6 cycle Explorer →
// Claude terminal → Personal terminal → Documents, skipping what is hidden (a closed panel, the terminal a zoom hides);
// the one-panel actions go straight to one. A panel gets back the element that last had the focus in it (a document's
// editor, an Explorer row); one never focused gets its entry point: the selected tab, or the terminal's input.
import { focusTerminal } from "./focusReturn";

export type PanelId = "explorer" | "claude" | "personal" | "documents";

/** The cycle's order: left to right, top to bottom. */
export const PANEL_ORDER: readonly PanelId[] = ["explorer", "claude", "personal", "documents"];

const SELECTOR: Readonly<Record<PanelId, string>> = {
  explorer: ".panel--explorer",
  claude: '[data-terminal-role="claude"]',
  personal: '[data-terminal-role="personal"]',
  documents: ".panel--documents",
};

const SELECTED_TAB = '[role="tab"][aria-selected="true"]';
/** Where a panel never focused before takes the focus, the first found: its selected tab (an open document's first). */
const ENTRY: Readonly<Record<"explorer" | "documents", readonly string[]>> = {
  explorer: [SELECTED_TAB],
  documents: [`.documents__tabs ${SELECTED_TAB}`, SELECTED_TAB],
};

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** The last element focused inside each panel element (gone with the element when a panel closes). */
const lastFocused = new WeakMap<Element, HTMLElement>();

function projectElement(projectId: string, doc: Document): HTMLElement | null {
  return doc.querySelector<HTMLElement>(`[data-project-id="${CSS.escape(projectId)}"]`);
}

/** The panel's element in the project, when it is shown. */
export function panelElement(
  projectId: string,
  panel: PanelId,
  doc: Document = document,
): HTMLElement | null {
  const el = projectElement(projectId, doc)?.querySelector<HTMLElement>(SELECTOR[panel]);
  return el && !el.closest("[hidden]") ? el : null;
}

/** The project's shown panels, in the cycle's order. */
export function shownPanels(projectId: string, doc: Document = document): PanelId[] {
  return PANEL_ORDER.filter((p) => panelElement(projectId, p, doc) !== null);
}

/** The panel holding `el` in the project, or null (the project tabs, the statusbar, the page). */
export function panelOf(
  projectId: string,
  el: Element | null,
  doc: Document = document,
): PanelId | null {
  if (!el) return null;
  return PANEL_ORDER.find((p) => panelElement(projectId, p, doc)?.contains(el) ?? false) ?? null;
}

const visible = (el: HTMLElement) => el.isConnected && !el.closest("[hidden]");

function tryFocus(el: HTMLElement | null | undefined): boolean {
  if (!el || !visible(el)) return false;
  el.focus();
  return el.ownerDocument.activeElement === el;
}

/** Gives the panel the focus; false when it is not shown or nothing in it can take the focus. */
export function focusPanel(projectId: string, panel: PanelId, doc: Document = document): boolean {
  const el = panelElement(projectId, panel, doc);
  if (!el) return false;
  if (panel === "claude" || panel === "personal") {
    // The terminal's input; without one yet (starting), the pane itself.
    return focusTerminal(projectId, panel) || tryFocus(el);
  }
  const last = lastFocused.get(el);
  if (last && el.contains(last) && tryFocus(last)) return true;
  return [...ENTRY[panel], FOCUSABLE].some((s) => tryFocus(el.querySelector<HTMLElement>(s)));
}

/**
 * Moves the focus to the next (`by` 1) or previous (-1) shown panel from the one holding `from`; from outside every
 * panel, to the first (or the last). A panel that cannot take the focus is passed over. Returns the panel focused.
 */
export function cyclePanel(
  projectId: string,
  by: 1 | -1,
  from: Element | null = document.activeElement,
  doc: Document = document,
): PanelId | null {
  const shown = shownPanels(projectId, doc);
  const current = panelOf(projectId, from, doc);
  const at = current ? shown.indexOf(current) : -1;
  let i = at >= 0 ? at : by === 1 ? -1 : 0;
  for (let n = 0; n < shown.length; n++) {
    i = (i + by + shown.length) % shown.length;
    // Back at the panel that has the focus: it keeps it.
    if (shown[i] === current) return current;
    if (focusPanel(projectId, shown[i]!, doc)) return shown[i]!;
  }
  return null;
}

/** Records the element focused inside a panel, so the panel gets it back. Returns the removal. */
export function installPanelFocusMemory(doc: Document = document): () => void {
  const all = PANEL_ORDER.map((p) => SELECTOR[p]).join(", ");
  const onFocusIn = (e: FocusEvent) => {
    if (!(e.target instanceof HTMLElement)) return;
    const panel = e.target.closest(all);
    if (panel) lastFocused.set(panel, e.target);
  };
  doc.addEventListener("focusin", onFocusIn);
  return () => doc.removeEventListener("focusin", onFocusIn);
}
