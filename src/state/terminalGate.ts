// The backend refuses `pty_spawn` behind the gate as well.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import { latestPerKey, without } from "./perProject";
import type { GateStatus } from "../ipc/types";

interface TerminalGateServices {
  status(projectId: string): Promise<GateStatus>;
  start(projectId: string): Promise<GateStatus>;
}

/** `loading` starts no shell. `error`: the status could not be read. */
type GateEntry =
  | { kind: "loading" }
  | { kind: "allowed" }
  | { kind: "closed"; busy: boolean; error: string | null }
  | { kind: "error"; message: string; busy: boolean };

export interface TerminalGateState {
  byProject: Readonly<Record<string, GateEntry>>;
  load(projectId: string): void;
  allow(projectId: string): void;
  /** This session only, without trusting the project. True when they may start now. */
  start(projectId: string): Promise<boolean>;
  forget(projectId: string): void;
}

export type TerminalGateStore = StoreApi<TerminalGateState>;

export const gateAllows = (e: GateEntry | undefined): boolean => e?.kind === "allowed";

export function createTerminalGate(services: TerminalGateServices): TerminalGateStore {
  const next = latestPerKey();
  return createStore<TerminalGateState>()((set, get) => {
    const put = (projectId: string, entry: GateEntry) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: entry } }));
    const answered = (allowed: boolean): GateEntry =>
      allowed ? { kind: "allowed" } : { kind: "closed", busy: false, error: null };
    return {
      byProject: {},
      load(projectId) {
        const current = next(projectId);
        if (!get().byProject[projectId]) put(projectId, { kind: "loading" });
        services.status(projectId).then(
          (g) => {
            if (current()) put(projectId, answered(g.allowed));
          },
          (e: unknown) => {
            if (current())
              put(projectId, { kind: "error", message: toIpcError(e).message, busy: false });
          },
        );
      },
      allow(projectId) {
        if (!(projectId in get().byProject)) return;
        next(projectId);
        put(projectId, { kind: "allowed" });
      },
      async start(projectId) {
        const was = get().byProject[projectId];
        if (!was || was.kind === "allowed") return gateAllows(was);
        if (was.kind === "loading" || was.busy) return false;
        const current = next(projectId);
        put(projectId, { ...was, busy: true });
        try {
          const g = await services.start(projectId);
          if (current()) put(projectId, answered(g.allowed));
          return g.allowed;
        } catch (e) {
          const message = toIpcError(e).message;
          if (current())
            put(
              projectId,
              was.kind === "error"
                ? { kind: "error", message, busy: false }
                : { kind: was.kind, busy: false, error: message },
            );
          return false;
        }
      },
      forget(projectId) {
        next(projectId);
        set((s) => (projectId in s.byProject ? { byProject: without(s.byProject, projectId) } : s));
      },
    };
  });
}

/** For a host without terminals: nothing has started. */
export const CLOSED_GATE: TerminalGateStore = createTerminalGate({
  status: () => new Promise(() => undefined),
  start: () => new Promise(() => undefined),
});
