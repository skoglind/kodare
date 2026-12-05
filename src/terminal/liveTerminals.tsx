// The TerminalHost used by the app: renders TerminalPane with the global terminal settings (font size, scrollback),
// which are loaded once at startup and can change later (font size, T-M2-06). A project in the background for
// BACKGROUND_TRIM_MS keeps at most BACKGROUND_SCROLLBACK lines per terminal (T-INV-71, STAB-19, D-276).
import { useEffect, useState } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useStore } from "zustand";
import type { ActivityStoreApi } from "../state/activity";
import type { TerminalRole } from "../state/layout";
import type { Ipc } from "../ipc/commands";
import { createSaver } from "../state/persistence";
import { createStatusPoller, type StatusPoller } from "./statusPoller";
import type { ClaudeWorklog } from "./claudeWorklog";
import type { RenderTerminal, TerminalSlot } from "./TerminalHost";
import { TerminalHeader, TerminalPane, type TerminalIpc, type TerminalLinks } from "./TerminalPane";
import { TerminalGateCard } from "./TerminalGateCard";
import { AiToolSlot } from "./AiToolPane";
import { createTerminalGate, gateAllows, type TerminalGateStore } from "../state/terminalGate";
import type { ProjectTrustStore } from "../state/projectTrust";
import type { AiToolStatus } from "../ipc/types";

export interface TerminalSettings {
  fontSize: number;
  scrollback: number;
}

export const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = { fontSize: 13, scrollback: 10_000 };

export type TerminalSettingsStore = StoreApi<TerminalSettings>;

/**
 * The scrollback of a project's terminals once it has been in the background for BACKGROUND_TRIM_MS (T-INV-71,
 * STAB-19, D-276): xterm.js keeps about 2.3 KB per 160-column line (measured: .kodare/workspace/quality/
 * memory-startup-2026-11-30.md), so 5 000 lines are about 12 MB per terminal, against 23 MB at the default 10 000 and
 * 230 MB at the 100 000 maximum. Lowering it drops the oldest lines; the active project keeps the setting.
 */
export const BACKGROUND_SCROLLBACK = 5_000;
/** How long a project stays in the background before its terminals are trimmed: a look at another project keeps
 * everything. */
export const BACKGROUND_TRIM_MS = 10 * 60_000;

/** The scrollback a terminal uses: the setting, or at most BACKGROUND_SCROLLBACK for a project long in the
 * background. */
export const scrollbackFor = (setting: number, longInBackground: boolean): number =>
  longInBackground ? Math.min(setting, BACKGROUND_SCROLLBACK) : setting;

/** Whether a project that is not `active` has been so for `ms` (false again as soon as it is active). */
function useLongInBackground(active: boolean, ms: number): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (active) {
      setLong(false);
      return;
    }
    const timer = setTimeout(() => setLong(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return long && !active;
}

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
  /** Ctrl+click on a web address or a project path in the output (T-INV-58); without it no links are shown. */
  links?: TerminalLinks;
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
  /** The terminal gate and the upper pane's AI tool (T-INV-11); without them every pane starts at once. */
  gates?: TerminalGates,
): RenderTerminal {
  const gateStore = gates?.gate ?? OPEN_GATE;
  function LiveTerminal(slot: TerminalSlot) {
    const { fontSize, scrollback: setting } = useStore(settings);
    const { projectId, role } = slot;
    const scrollback = scrollbackFor(setting, useLongInBackground(slot.active, BACKGROUND_TRIM_MS));
    const allowed = useStore(gateStore, (s) => !gates || gateAllows(s.byProject[projectId]));
    const header = <TerminalHeader title={slot.title} root={slot.root} cwd={slot.cwd} />;
    if (!allowed && gates)
      return (
        <>
          {header}
          <TerminalGateCard projectId={projectId} gate={gates.gate} trust={gates.trust} />
        </>
      );
    const pane = (install: boolean) => (
      <TerminalPane
        {...slot}
        fontSize={fontSize}
        scrollback={scrollback}
        ipc={ipc}
        status={status}
        worklog={worklog}
        notify={notify}
        install={install}
        links={events.links}
        trust={gates?.trust}
        onCwd={(cwd) => events.setCwd?.(projectId, role, cwd)}
        onOutput={() => {
          if (!events.isActive?.(projectId)) events.activity?.getState().markUnseen(projectId);
        }}
        onBusy={(busy) => events.activity?.getState().setBusy(projectId, role, busy)}
      />
    );
    if (role === "claude" && gates?.aiTools)
      return <AiToolSlot check={gates.aiTools} terminal={pane} header={header} />;
    return pane(false);
  }
  return (slot) => <LiveTerminal key={`${slot.projectId}:${slot.role}`} {...slot} />;
}

/** The terminal gate and the upper pane's AI tool (T-INV-11, SEC-07, D-023 amended). */
export interface TerminalGates {
  gate: TerminalGateStore;
  trust: ProjectTrustStore;
  /** Whether the upper terminal's AI tool is there (never installs anything). */
  aiTools?(): Promise<AiToolStatus>;
}

/** A gate store for a host without gates (never read: `gates` is absent then). */
const OPEN_GATE: TerminalGateStore = createTerminalGate({
  status: () => Promise.resolve({ allowed: true, trusted: false }),
  start: () => Promise.resolve({ allowed: true, trusted: false }),
});
