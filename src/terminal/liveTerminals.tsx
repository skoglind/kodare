import { useEffect, useRef, useState } from "react";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useStore } from "zustand";
import { setAgent, setDeaf } from "../state/agents";
import type { ActivityStoreApi } from "../state/activity";
import type { TerminalRole } from "../state/layout";
import type { Ipc } from "../ipc/commands";
import { createSaver } from "../state/persistence";
import { createStatusPoller, type StatusPoller } from "./statusPoller";
import type { ClaudeInput } from "./claudeInput";
import type { RenderTerminal, TerminalSlot } from "./TerminalHost";
import { TerminalHeader, TerminalPane, type TerminalIpc, type TerminalLinks } from "./TerminalPane";
import { SetupWaitCard, TerminalGateCard } from "./TerminalGateCard";
import { AiToolSlot } from "./AiToolPane";
import { gateAllows, type TerminalGateStore } from "../state/terminalGate";
import { isTrusted, type ProjectTrustStore } from "../state/projectTrust";
import { setupAnswered, type SetupOffersStore } from "../ui/setup/setupOffer";
import type { AgentId, AiToolStatus } from "../ipc/types";
import { useNextAgent } from "../state/agents";

export interface TerminalSettings {
  fontSize: number;
}

const DEFAULT_TERMINAL_SETTINGS: TerminalSettings = { fontSize: 13 };
const SCROLLBACK = 10_000;

export type TerminalSettingsStore = StoreApi<TerminalSettings>;

/**
 * Lines kept once a project has been in the background for BACKGROUND_TRIM_MS: xterm.js keeps about 2.3 KB per
 * 160-column line, so 12 MB per terminal. Lowering it drops the oldest lines.
 */
const BACKGROUND_SCROLLBACK = 5_000;
/** Long enough that a look at another project drops nothing. */
const BACKGROUND_TRIM_MS = 10 * 60_000;

const scrollbackFor = (setting: number, longInBackground: boolean): number =>
  longInBackground ? Math.min(setting, BACKGROUND_SCROLLBACK) : setting;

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

/** `step` 0: back to the default. */
function nextFontSize(current: number, step: 1 | -1 | 0): number {
  if (step === 0) return DEFAULT_TERMINAL_SETTINGS.fontSize;
  return Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, Math.round(current) + step));
}

/**
 * Font size for all terminals: applied at once, saved 500 ms after the last change. Steps before the settings are
 * loaded are ignored: they would overwrite the user's size.
 */
export function createFontSizeControl(
  settings: TerminalSettingsStore,
  save: (size: number) => Promise<void>,
  delayMs = 500,
) {
  let loaded = false;
  const saver = createSaver(save, delayMs);
  return {
    /** Also when loading failed: then the defaults are what is shown. */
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
    /** A reload from disk must not undo a size that is not written yet. */
    pending: () => saver.pending(),
  };
}

export function createTerminalSettings(): TerminalSettingsStore {
  return createStore<TerminalSettings>()(() => DEFAULT_TERMINAL_SETTINGS);
}

interface TerminalEvents {
  setCwd?(projectId: string, role: TerminalRole, cwd: string): void;
  activity?: ActivityStoreApi;
  /** Whether Claude Code's terminal offers to go on with a session that was killed. */
  interrupted?(projectId: string, on: boolean): void;
  /**
   * Read from the store, not from the last render: output between activation and the next render must not mark the
   * active tab.
   */
  isActive?(projectId: string): boolean;
  /** The output is Kodare's own doing now (an idle pause): no news for the user. */
  quiet?(projectId: string): boolean;
  links?: TerminalLinks;
}

export function createTerminalHost(
  ipc: TerminalIpc & Pick<Ipc, "ptyStatus">,
  settings: TerminalSettingsStore,
  notify: (text: string) => void,
  gates: TerminalGates,
  events: TerminalEvents = {},
  status: StatusPoller = createStatusPoller(ipc),
  worklog?: ClaudeInput,
): RenderTerminal {
  function LiveTerminal(slot: TerminalSlot) {
    const { fontSize } = useStore(settings);
    const { projectId, role } = slot;
    const scrollback = scrollbackFor(
      SCROLLBACK,
      useLongInBackground(slot.active, BACKGROUND_TRIM_MS),
    );
    const allowed = useStore(gates.gate, (s) => gateAllows(s.byProject[projectId]));
    const waits = useSetupWait(gates, projectId) && role === "claude";
    const chosen = useNextAgent(projectId).id;
    // A terminal that has started stays, whatever is asked or revoked later.
    const begun = useRef(false);
    if (allowed && !waits) begun.current = true;
    const header = <TerminalHeader title={slot.title} root={slot.root} cwd={slot.cwd} />;
    if (!begun.current)
      return (
        <>
          {header}
          {allowed ? (
            <SetupWaitCard projectId={projectId} offers={gates.setup} />
          ) : (
            <TerminalGateCard projectId={projectId} gate={gates.gate} trust={gates.trust} />
          )}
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
        trust={gates.trust}
        onCwd={(cwd) => events.setCwd?.(projectId, role, cwd)}
        onOutput={() => {
          if (role === "claude" && events.quiet?.(projectId)) return;
          if (!events.isActive?.(projectId)) events.activity?.getState().markUnseen(projectId);
        }}
        onBusy={(busy) => events.activity?.getState().setBusy(projectId, role, busy)}
        onAgent={(agent) => role === "claude" && setAgent(projectId, agent)}
        onDeaf={(deaf) => role === "claude" && setDeaf(projectId, deaf)}
        onInterrupted={(on) => events.interrupted?.(projectId, on)}
      />
    );
    const { aiTools, agents } = gates;
    if (role === "claude" && aiTools)
      return (
        <AiToolSlot
          check={() => aiTools(projectId)}
          chosen={chosen}
          agents={agents && { ...agents, use: (id) => agents.use(projectId, id) }}
          terminal={pane}
          header={header}
        />
      );
    return pane(false);
  }
  return (slot) => <LiveTerminal key={`${slot.projectId}:${slot.role}`} {...slot} />;
}

/** Whether Claude Code waits for the set-up's answer, or for whether it is asked at all. */
function useSetupWait({ trust: trusts, setup }: TerminalGates, projectId: string): boolean {
  const trust = useStore(trusts, (s) => s.byProject[projectId]);
  const answered = useStore(setup, (s) => setupAnswered(s, projectId));
  return trust === undefined || trust.kind === "loading" || (isTrusted(trust) && !answered);
}

interface TerminalGates {
  gate: TerminalGateStore;
  trust: ProjectTrustStore;
  setup: SetupOffersStore;
  /** Never installs anything. */
  aiTools?(projectId: string): Promise<AiToolStatus>;
  agents?: {
    installed(): Promise<readonly AgentId[]>;
    use(projectId: string, id: AgentId): Promise<void>;
  };
}
