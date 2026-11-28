// The TerminalHost used by the app: renders TerminalPane with the global terminal settings (font size, scrollback),
// which are loaded once at startup and can change later (font size, T-M2-06).
import { createStore, type StoreApi } from "zustand/vanilla";
import { useStore } from "zustand";
import type { ActivityStoreApi } from "../state/activity";
import type { TerminalRole } from "../state/layout";
import type { Ipc } from "../ipc/commands";
import { createSaver } from "../state/persistence";
import { createStatusPoller, type StatusPoller } from "./statusPoller";
import type { ClaudeWorklog } from "./claudeWorklog";
import type { RenderTerminal, TerminalSlot } from "./TerminalHost";
import { TerminalPane, type TerminalIpc } from "./TerminalPane";

export interface TerminalSettings {
  fontSize: number;
  scrollback: number;
}

export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = { fontSize: 13, scrollback: 10_000 };

export type TerminalSettingsStore = StoreApi<TerminalSettings>;

export const FONT_SIZE_MIN = 6;
export const FONT_SIZE_MAX = 72;

/** The font size after Ctrl+= (+1), Ctrl+- (-1) or Ctrl+0 (back to the default), within 6–72. */
export function nextFontSize(current: number, step: 1 | -1 | 0): number {
  if (step === 0) return DEFAULT_TERMINAL_SETTINGS.fontSize;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(current) + step));
}

/**
 * Ctrl+= / Ctrl+- / Ctrl+0 for all terminals (AC-M2-21): applied at once, saved 500 ms after the last change through
 * the injected `save`. Steps before the settings are loaded are ignored (they would count from the default and then
 * overwrite the user's size); `flush` writes a pending change at once, e.g. before the window closes (F-T-M2-06-05).
 */
export function createFontSizeControl(
  settings: TerminalSettingsStore,
  save: (size: number) => Promise<void>,
  delayMs = 500,
) {
  let loaded = false;
  const saver = createSaver(save, delayMs);
  return {
    /** Call once the global settings were loaded (or failed to load: then the defaults are what is shown). */
    loaded() {
      loaded = true;
    },
    adjust(step: 1 | -1 | 0) {
      if (!loaded) return;
      const fontSize = nextFontSize(settings.getState().fontSize, step);
      if (fontSize === settings.getState().fontSize) return;
      settings.setState({ fontSize });
      saver.schedule(fontSize);
    },
    flush: () => saver.flush(),
    /** A size of this session's not yet (or just being) written: a reload from disk must not undo it. */
    pending: () => saver.pending(),
  };
}

export function createTerminalSettings(): TerminalSettingsStore {
  return createStore<TerminalSettings>()(() => DEFAULT_TERMINAL_SETTINGS);
}

/** Where the panes report what happens in them (T-M2-07); all optional. */
export interface TerminalEvents {
  /** A terminal's directory changed: record it in project.json. */
  setCwd?(projectId: string, role: TerminalRole, cwd: string): void;
  /** Tab markers. */
  activity?: ActivityStoreApi;
  /**
   * Whether the project is the active one right now (from the store, not from the last render), so output arriving
   * between activation and the next render never marks the active tab (F-T-M2-07-03).
   */
  isActive?(projectId: string): boolean;
}

export function createTerminalHost(
  ipc: TerminalIpc & Pick<Ipc, "ptyStatus">,
  settings: TerminalSettingsStore,
  notify: (text: string) => void,
  events: TerminalEvents = {},
  // One status poller for every terminal (F-M2-A-02); the caller may share it (the close questions, T-M4-06).
  status: StatusPoller = createStatusPoller(ipc),
  /** The worklog lines for Claude Code (T-M4-15). */
  worklog?: ClaudeWorklog,
): RenderTerminal {
  function LiveTerminal(slot: TerminalSlot) {
    const { fontSize, scrollback } = useStore(settings);
    const { projectId, role } = slot;
    return (
      <TerminalPane
        {...slot}
        fontSize={fontSize}
        scrollback={scrollback}
        ipc={ipc}
        status={status}
        worklog={worklog}
        notify={notify}
        onCwd={(cwd) => events.setCwd?.(projectId, role, cwd)}
        onOutput={() => {
          if (!events.isActive?.(projectId)) events.activity?.getState().markUnseen(projectId);
        }}
        onBusy={(busy) => events.activity?.getState().setBusy(projectId, role, busy)}
      />
    );
  }
  return (slot) => <LiveTerminal key={`${slot.projectId}:${slot.role}`} {...slot} />;
}
