// Typing focus goes back to the terminal after a pointer click elsewhere (T-UX-01, D-194): a click on a widget, a
// button, a tab, the statusbar or empty space would otherwise leave the keyboard focus there (or on the page body),
// and the next keystrokes meant for Claude Code would go nowhere. Clicks into something that takes text or is driven
// by the keyboard after the click (inputs, editors, Documents, dialogs, menus, the Explorer and search trees) keep
// their focus; keyboard activation (Tab, Enter, Space) never triggers it.
import { createStore } from "zustand/vanilla";
import type { TerminalRole } from "../state/layout";

/**
 * Where a click keeps its focus: text-taking elements, dialogs and menus, keyboard-driven lists (the Explorer and
 * search results are trees: F2, Delete and arrows follow the click), the Documents panel (documents, Settings,
 * decisions), and anything marked `data-keeps-focus`.
 */
export const KEEPS_FOCUS = [
  "input",
  "textarea",
  "select",
  '[contenteditable]:not([contenteditable="false"])',
  "[data-shortcut-capture]",
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="tree"]',
  '[role="grid"]',
  ".panel--documents",
  "iframe",
  "[data-keeps-focus]",
].join(", ");

const TERMINAL = "[data-terminal-role]";

/** Whether focus return is on (`terminal.focusReturn`, default true; set from the global settings). */
export const focusReturnStore = createStore<{ enabled: boolean }>(() => ({ enabled: true }));

export interface FocusReturnOptions {
  /** The active project's id (the one whose terminal gets the focus). */
  activeProjectId(): string | null;
  /** True while something owns the keyboard (a modal dialog, the quick-open palette). */
  blocked(): boolean;
  /** Runs `fn` after the click's own handlers and React's update (default: a microtask). */
  defer?(fn: () => void): void;
}

/** The terminal's text input (xterm's helper textarea), or null when the terminal has none (yet). */
export function terminalInput(section: Element): HTMLElement | null {
  return section.querySelector<HTMLElement>("textarea.xterm-helper-textarea");
}

/** The pane `<section>` of a project's terminal, when it is in the page and not hidden. */
export function terminalSection(projectId: string, role: TerminalRole): HTMLElement | null {
  const project = document.querySelector<HTMLElement>(`[data-project-id="${projectId}"]`);
  const section = project?.querySelector<HTMLElement>(`${TERMINAL}[data-terminal-role="${role}"]`);
  return section && !section.hidden ? section : null;
}

/** Focuses the project's terminal input; false when there is none to focus. */
export function focusTerminal(projectId: string, role: TerminalRole): boolean {
  const section = terminalSection(projectId, role);
  const input = section && terminalInput(section);
  if (!input) return false;
  input.focus();
  return document.activeElement === input;
}

/** Whether a click on `target`, with the focus now on `active`, should give the focus back to a terminal. */
export function wantsTerminalFocus(target: Element | null, active: Element | null): boolean {
  if (!target) return false;
  // The terminal itself (its own click focuses xterm; the header forwards it, `forwardPaneFocus`).
  if (target.closest(TERMINAL)) return false;
  if (target.closest(KEEPS_FOCUS)) return false;
  // The click's handler put the focus somewhere that keeps it (a field it opened, a document it showed).
  if (active && active !== document.body && active.closest(`${KEEPS_FOCUS}, ${TERMINAL}`))
    return false;
  // Text the user is selecting stays selected.
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed && selection.toString() !== "") return false;
  return true;
}

/**
 * Installs the handler on `doc` and returns its removal. Remembers the last terminal focused per project (the Claude
 * terminal when none was) and gives it the focus after a pointer click that does not keep its own.
 */
export function installFocusReturn(
  options: FocusReturnOptions,
  doc: Document = document,
): () => void {
  const last = new Map<string, TerminalRole>();
  // A microtask: after the click's own handlers and React's synchronous update (both run before this document-level
  // listener), but before the next input event — with a timeout, keys typed at once could still go to the clicked
  // element (seen in E2E: WebDriver types right after its click).
  const defer = options.defer ?? ((fn: () => void) => queueMicrotask(fn));

  const onFocusIn = (e: FocusEvent) => {
    if (!(e.target instanceof Element)) return;
    const pane = e.target.closest<HTMLElement>(TERMINAL);
    const projectId = pane?.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    const role = pane?.dataset.terminalRole;
    if (projectId && (role === "claude" || role === "personal")) last.set(projectId, role);
  };

  const onClick = (e: MouseEvent) => {
    // detail is 0 for a click made with the keyboard (Enter / Space on a button): keyboard users keep their place.
    if (e.detail === 0 || e.button !== 0) return;
    const target = e.target instanceof Element ? e.target : null;
    defer(() => {
      if (!focusReturnStore.getState().enabled || options.blocked()) return;
      const projectId = options.activeProjectId();
      if (!projectId) return;
      if (!wantsTerminalFocus(target, doc.activeElement)) return;
      const role = last.get(projectId) ?? "claude";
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

/**
 * For the terminal pane's `onFocus`: when the pane itself gets the focus (a click on its header, Tab), the focus moves
 * on into the terminal's input so typing reaches the shell.
 */
export function forwardPaneFocus(e: { target: EventTarget; currentTarget: HTMLElement }): void {
  if (e.target !== e.currentTarget) return;
  terminalInput(e.currentTarget)?.focus();
}
