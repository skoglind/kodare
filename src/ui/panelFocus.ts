import { focusTerminal } from "./focusReturn";

export type PanelId = "explorer" | "claude" | "personal" | "documents";

const PANEL_ORDER: readonly PanelId[] = ["explorer", "claude", "personal", "documents"];

/**
 * Where F6 stops, as the window is laid out. The bottom bar is a Shift+Tab before the statusbar:
 * one stop for both keeps the round short.
 */
type Stop = PanelId | "strip" | "claudeBar" | "personalBar" | "notices" | "bars";
const STOPS: readonly Stop[] = [
  "strip",
  "explorer",
  "claude",
  "claudeBar",
  "personal",
  "personalBar",
  "documents",
  "notices",
  "bars",
];

const AROUND = {
  strip: ".notice-strip",
  notices: ".notices",
  bars: ".bottombar, .statusbar",
} as const;
const BAR = ".terminal-resume";

/** In a stop of its own: the message at the top, or the bar over a terminal. */
export const holdsPanelStop = (el: Element): boolean =>
  el.closest(`${AROUND.strip}, ${BAR}`) !== null;

const SELECTOR: Readonly<Record<PanelId, string>> = {
  explorer: ".panel--explorer",
  claude: '[data-terminal-role="claude"]',
  personal: '[data-terminal-role="personal"]',
  documents: ".panel--documents",
};

const SELECTED_TAB = '[role="tab"][aria-selected="true"]';
const ENTRY: Readonly<Record<"explorer" | "documents", readonly string[]>> = {
  explorer: [SELECTED_TAB],
  documents: [`.documents__tabs ${SELECTED_TAB}`, SELECTED_TAB],
};

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/** By panel, left tab, and what is around the panels. */
const lastFocused = new WeakMap<Element, HTMLElement>();
/** In either row of the stop `bars`. */
let lastInBars: HTMLElement | null = null;

function projectElement(projectId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-project-id="${CSS.escape(projectId)}"]`);
}

export function panelElement(projectId: string, panel: PanelId): HTMLElement | null {
  const el = projectElement(projectId)?.querySelector<HTMLElement>(SELECTOR[panel]);
  return el && !el.closest("[hidden]") ? el : null;
}

export function panelOf(projectId: string, el: Element | null): PanelId | null {
  if (!el) return null;
  return PANEL_ORDER.find((p) => panelElement(projectId, p)?.contains(el) ?? false) ?? null;
}

const visible = (el: HTMLElement) => el.isConnected && !el.closest("[hidden]");

function tryFocus(el: HTMLElement | null | undefined): boolean {
  if (!el || !visible(el)) return false;
  el.focus();
  return el.ownerDocument.activeElement === el;
}

export function focusPanel(projectId: string, panel: PanelId): boolean {
  const el = panelElement(projectId, panel);
  if (!el) return false;
  if (panel === "claude" || panel === "personal") {
    // Without an input yet (starting), the pane itself.
    return focusTerminal(projectId, panel) || tryFocus(el);
  }
  const last = lastFocused.get(el);
  if (last && el.contains(last) && tryFocus(last)) return true;
  return [...ENTRY[panel], FOCUSABLE].some((s) => tryFocus(el.querySelector<HTMLElement>(s)));
}

const isPanel = (stop: Stop): stop is PanelId => (PANEL_ORDER as readonly Stop[]).includes(stop);

/** The parts of a stop that is not a panel. */
function partsOf(projectId: string, stop: Exclude<Stop, PanelId>): HTMLElement[] {
  const all =
    stop === "claudeBar" || stop === "personalBar"
      ? panelElement(
          projectId,
          stop === "claudeBar" ? "claude" : "personal",
        )?.querySelectorAll<HTMLElement>(BAR)
      : document.querySelectorAll<HTMLElement>(AROUND[stop]);
  return [...(all ?? [])];
}

function stopOf(projectId: string, el: Element | null): Stop | null {
  const outside = STOPS.find(
    (s) => !isPanel(s) && partsOf(projectId, s).some((p) => p.contains(el)),
  );
  return outside ?? panelOf(projectId, el);
}

const focusFirst = (within: Element): boolean =>
  [...within.querySelectorAll<HTMLElement>(FOCUSABLE)].some(tryFocus);

function focusStop(projectId: string, stop: Stop): boolean {
  if (isPanel(stop)) return focusPanel(projectId, stop);
  const parts = partsOf(projectId, stop);
  if (tryFocus(stop === "bars" ? lastInBars : parts[0] && lastFocused.get(parts[0]))) return true;
  // The statusbar first.
  if (stop === "bars") parts.reverse();
  return parts.some(focusFirst);
}

/** From outside every stop: the first (or the last). Returns the stop that has the focus. */
export function cyclePanel(projectId: string, by: 1 | -1): Stop | null {
  const current = stopOf(projectId, document.activeElement);
  let i = current ? STOPS.indexOf(current) : by === 1 ? -1 : 0;
  for (let n = 0; n < STOPS.length; n++) {
    i = (i + by + STOPS.length) % STOPS.length;
    if (STOPS[i] === current) return current;
    if (focusStop(projectId, STOPS[i]!)) return STOPS[i]!;
  }
  return null;
}

/** The list of a left tab that shows: its current row, what last had the focus in it, else the tab. */
export function focusLeftTab(projectId: string, tab: string): void {
  const panel = document.getElementById(`left-panel-${projectId}-${tab}`);
  const list = panel?.querySelector<HTMLElement>(
    '[data-task-row][tabindex="0"], [data-decision-row][tabindex="0"], [role="tree"]',
  );
  const last = panel ? lastFocused.get(panel) : undefined;
  if (tryFocus(list) || tryFocus(last)) return;
  tryFocus(document.getElementById(`left-tab-${projectId}-${tab}`));
}

/** They come and go, and with them what had the focus. */
const PASSING = `${AROUND.strip}, ${AROUND.notices}, ${BAR}`;

export function installPanelFocusMemory(): () => void {
  const all = [...PANEL_ORDER.map((p) => SELECTOR[p]), ...Object.values(AROUND)].join(", ");
  /** Outside what passes: where the focus goes back to. */
  let before: HTMLElement | null = null;
  let watched: MutationObserver | null = null;
  let held = false;

  const giveBack = (passing: Element) => {
    watched?.disconnect();
    watched = null;
    const act = () => {
      if (document.activeElement !== null && document.activeElement !== document.body) return;
      if (!(passing.isConnected && focusFirst(passing))) tryFocus(before);
    };
    // A held Enter would go on there: in a terminal it answers Claude Code's question.
    if (held) document.addEventListener("keyup", act, { once: true });
    else act();
  };

  const onFocusIn = (e: FocusEvent) => {
    const el = e.target;
    if (!(el instanceof HTMLElement)) return;
    for (const part of [el.closest(all), el.closest('[role="tabpanel"]')])
      if (part) lastFocused.set(part, el);
    if (el.closest(AROUND.bars)) lastInBars = el;
    watched?.disconnect();
    watched = null;
    const passing = el.closest(PASSING);
    if (!passing) {
      before = el;
      return;
    }
    watched = new MutationObserver(() => {
      if (!el.isConnected) giveBack(passing);
    });
    watched.observe(passing, { childList: true, subtree: true });
    if (passing.parentElement) watched.observe(passing.parentElement, { childList: true });
  };
  const onKeyDown = () => (held = true);
  const onKeyUp = () => (held = false);
  document.addEventListener("focusin", onFocusIn);
  document.addEventListener("keydown", onKeyDown, { capture: true });
  document.addEventListener("keyup", onKeyUp, { capture: true });
  return () => {
    watched?.disconnect();
    document.removeEventListener("focusin", onFocusIn);
    document.removeEventListener("keydown", onKeyDown, { capture: true });
    document.removeEventListener("keyup", onKeyUp, { capture: true });
  };
}
