// The terminal gate (T-INV-11, SEC-07; DEC-000013 `terminal_gate`), as the frontend knows it: read with
// `terminal_gate_status` when a project opens. A folder Kodare does not know and the user does not trust gets no
// shells until the user answers in the terminal panes: "Trust and start" (the project's trust, D-135), or "Not now"
// (the panes stay stopped, with "Start terminals" for this session). The backend refuses `pty_spawn` behind the gate
// as well; a trust given anywhere (the notice in Documents, Settings › Project) opens it too.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { GateStatus } from "../ipc/types";

export interface TerminalGateServices {
  status(projectId: string): Promise<GateStatus>;
  start(projectId: string): Promise<GateStatus>;
}

/**
 * - `loading`: not known yet — no shell starts;
 * - `allowed`: the terminals start;
 * - `ask`: the panes ask; `notNow`: answered "Not now", the panes offer to start them;
 * - `error`: the status could not be read (shown with "Start terminals").
 */
export type GateEntry =
  | { kind: "loading" }
  | { kind: "allowed" }
  | { kind: "ask" | "notNow"; busy: boolean; error: string | null }
  | { kind: "error"; message: string; busy: boolean };

export interface TerminalGateState {
  byProject: Readonly<Record<string, GateEntry>>;
  /** Reads the project's gate (again). */
  load(projectId: string): void;
  /** The project became trusted (D-135): its terminals start. */
  allow(projectId: string): void;
  /** "Not now": the panes stay stopped and offer "Start terminals". */
  notNow(projectId: string): void;
  /** "Start terminals": this session only, without trusting the project. True when they may start now. */
  start(projectId: string): Promise<boolean>;
  /** Shows an error in the question (a failed trust). */
  failed(projectId: string, message: string): void;
  /** The project closed. */
  forget(projectId: string): void;
}

export type TerminalGateStore = StoreApi<TerminalGateState>;

/** Whether the project's terminals may start. */
export const gateAllows = (e: GateEntry | undefined): boolean => e?.kind === "allowed";

export function createTerminalGate(services: TerminalGateServices): TerminalGateStore {
  /** The latest request per project: an older answer that comes late is ignored. */
  const requests = new Map<string, number>();
  return createStore<TerminalGateState>()((set, get) => {
    const put = (projectId: string, entry: GateEntry) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: entry } }));
    const next = (projectId: string) => {
      const n = (requests.get(projectId) ?? 0) + 1;
      requests.set(projectId, n);
      return () => requests.get(projectId) === n;
    };
    const asked = (allowed: boolean, was: GateEntry | undefined): GateEntry =>
      allowed
        ? { kind: "allowed" }
        : { kind: was?.kind === "notNow" ? "notNow" : "ask", busy: false, error: null };
    return {
      byProject: {},
      load(projectId) {
        const current = next(projectId);
        if (!get().byProject[projectId]) put(projectId, { kind: "loading" });
        Promise.resolve()
          .then(() => services.status(projectId))
          .then(
            (g) => {
              if (current()) put(projectId, asked(g.allowed, get().byProject[projectId]));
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
      notNow(projectId) {
        const e = get().byProject[projectId];
        if (e?.kind !== "ask") return;
        put(projectId, { kind: "notNow", busy: false, error: null });
      },
      async start(projectId) {
        const was = get().byProject[projectId];
        if (!was || was.kind === "allowed") return gateAllows(was);
        if (was.kind === "loading" || was.busy) return false;
        const current = next(projectId);
        put(projectId, { ...was, busy: true });
        try {
          const g = await services.start(projectId);
          if (current()) put(projectId, asked(g.allowed, was));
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
      failed(projectId, message) {
        const e = get().byProject[projectId];
        if (e?.kind === "ask" || e?.kind === "notNow") put(projectId, { ...e, error: message });
      },
      forget(projectId) {
        next(projectId);
        set((s) => {
          if (!(projectId in s.byProject)) return s;
          const byProject = { ...s.byProject };
          delete byProject[projectId];
          return { byProject };
        });
      },
    };
  });
}
