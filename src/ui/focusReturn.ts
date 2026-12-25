// A click on a button, a tab or empty space would leave the keyboard focus there, and the next
// keystrokes meant for Claude Code would go nowhere.
import { keep, oneOf, readKept } from "../state/keptView";
import type { TerminalRole } from "../state/layout";

/**
 * The Explorer and search results count as keyboard-driven: F2, Delete and arrows follow the click.
 */
const KEEPS_FOCUS = [
  "input",
  "textarea",
  "select",
  '[contenteditable]:not([contenteditable="false"])',
  "[data-shortcut-capture]",
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="tree"]',
  '[role="grid"]',
  ".panel--documents",
  "iframe",
  "[data-keeps-focus]",
].join(", ");

const TERMINAL = "[data-terminal-role]";
/** The terminal that had the focus last, also in the session before. */
const LAST = "terminal";
const isRole = oneOf<TerminalRole>("claude", "personal");

interface FocusReturnOptions {
  activeProjectId(): string | null;
  blocked(): boolean;
  defer?(fn: () => void): void;
}

/** xterm's helper textarea; null when the terminal has none (yet). */
function terminalInput(section: Element): HTMLElement | null {
  return section.querySelector<HTMLElement>("textarea.xterm-helper-textarea");
}

export function terminalSection(projectId: string, role: TerminalRole): HTMLElement | null {
  const project = document.querySelector<HTMLElement>(`[data-project-id="${projectId}"]`);
  const section = project?.querySelector<HTMLElement>(`${TERMINAL}[data-terminal-role="${role}"]`);
  return section && !section.hidden ? section : null;
}

export function focusTerminal(projectId: string, role: TerminalRole): boolean {
  const section = terminalSection(projectId, role);
  const input = section && terminalInput(section);
  if (!input) return false;
  input.focus();
  return document.activeElement === input;
}

/** Before a view the user asked for has rendered: a key typed meanwhile goes nowhere. */
export function leaveTerminal(): void {
  const at = document.activeElement;
  if (at instanceof HTMLElement && at.closest(TERMINAL)) at.blur();
}

/** A field in Settings or the usage rules saves on blur, which an element taken away never gets. */
export function leaveSettingsField(): void {
  if (typeof document === "undefined") return;
  const at = document.activeElement;
  if (at instanceof HTMLElement && at.closest("[data-settings-tab]")) at.blur();
}

/** `TerminalPane.tsx` listens for it on `.terminal__xterm`. */
export const SHOW_END = "kodare-show-end";

export function showTerminalEnd(projectId: string, role: TerminalRole): void {
  terminalSection(projectId, role)
    ?.querySelector(".terminal__xterm")
    ?.dispatchEvent(new Event(SHOW_END));
}

export type TerminalAct = "restart" | "clear";
/** `TerminalPane.tsx` listens for it on `.terminal__xterm`; `detail` is a `TerminalAct`. */
export const TERMINAL_ACT = "kodare-terminal-act";

/** The terminal of the project that had the focus last; Claude Code's when none had. */
export const lastTerminal = (projectId: string): TerminalRole =>
  readKept(projectId, LAST, isRole) ?? "claude";

export function actOnTerminal(projectId: string, role: TerminalRole, act: TerminalAct): void {
  terminalSection(projectId, role)
    ?.querySelector(".terminal__xterm")
    ?.dispatchEvent(new CustomEvent<TerminalAct>(TERMINAL_ACT, { detail: act }));
}

function wantsTerminalFocus(target: Element | null, active: Element | null): boolean {
  if (!target) return false;
  // Its own click focuses xterm; the header forwards it.
  if (target.closest(TERMINAL)) return false;
  if (target.closest(KEEPS_FOCUS)) return false;
  // The click's handler put the focus somewhere that keeps it.
  if (active && active !== document.body && active.closest(`${KEEPS_FOCUS}, ${TERMINAL}`))
    return false;
  // Text the user is selecting stays selected.
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString() !== "") return false;
  return true;
}

export function installFocusReturn(
  options: FocusReturnOptions,
  doc: Document = document,
): () => void {
  // A microtask: after the click's own handlers and React's synchronous update, but before the next
  // input event. With a timeout, keys typed at once could still go to the clicked element.
  const defer = options.defer ?? ((fn: () => void) => queueMicrotask(fn));

  const onFocusIn = (e: FocusEvent) => {
    if (!(e.target instanceof Element)) return;
    const pane = e.target.closest<HTMLElement>(TERMINAL);
    const projectId = pane?.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    const role = pane?.dataset.terminalRole;
    if (projectId && (role === "claude" || role === "personal")) keep(projectId, LAST, role);
  };

  const onClick = (e: MouseEvent) => {
    // `detail` is 0 for a click made with the keyboard: keyboard users keep their place.
    if (e.detail === 0 || e.button !== 0) return;
    const target = e.target instanceof Element ? e.target : null;
    defer(() => {
      if (options.blocked()) return;
      const projectId = options.activeProjectId();
      if (!projectId) return;
      if (!wantsTerminalFocus(target, doc.activeElement)) return;
      const role = lastTerminal(projectId);
      if (!focusTerminal(projectId, role) && role !== "claude") focusTerminal(projectId, "claude");
    });
  };

  doc.addEventListener("focusin", onFocusIn);
  doc.addEventListener("click", onClick);
  return () => {
    doc.removeEventListener("focusin", onFocusIn);
    doc.removeEventListener("click", onClick);
  };
}

export function forwardPaneFocus(e: { target: EventTarget; currentTarget: HTMLElement }): void {
  if (e.target !== e.currentTarget) return;
  terminalInput(e.currentTarget)?.focus();
}
