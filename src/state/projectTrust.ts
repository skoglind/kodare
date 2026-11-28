// One "Trust this project" decision per project (D-135, T-TRUST-01), as the frontend knows it: read with
// `project_trust_status` when a project opens, changed only by the user's click (the notice in Documents, Settings ›
// Project) through `project_trust_set`. Until the answer is known a project counts as untrusted (the gates show).
// "Not now" in the notice is kept for this session per canonical root: the notice does not come back for that project
// (it stays untrusted; Settings › Project can still trust it).
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { ProjectTrust } from "../ipc/types";

export interface ProjectTrustServices {
  status(projectId: string): Promise<ProjectTrust>;
  set(projectId: string, trusted: boolean): Promise<ProjectTrust>;
}

export type TrustEntry =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "known"; trusted: boolean; root: string; busy: boolean; error: string | null };

export interface ProjectTrustState {
  byProject: Readonly<Record<string, TrustEntry>>;
  /** Canonical roots whose notice was answered "Not now" in this session. */
  notNow: Readonly<Record<string, true>>;
  /** Reads the project's trust (again). */
  load(projectId: string): void;
  /** Trusts or revokes: the user's explicit action. True when the state is now `trusted`. */
  set(projectId: string, trusted: boolean): Promise<boolean>;
  /** "Not now": the notice is not shown again for this project in this session. */
  dismiss(projectId: string): void;
  /** The project closed (its "Not now" stays for the session). */
  forget(projectId: string): void;
}

export type ProjectTrustStore = StoreApi<ProjectTrustState>;

/** Whether the project is trusted (false while unknown). */
export const isTrusted = (e: TrustEntry | undefined): boolean => e?.kind === "known" && e.trusted;

/** Whether the notice asks about this project: known untrusted, not answered "Not now" in this session. */
export const asksTrust = (s: ProjectTrustState, projectId: string): boolean => {
  const e = s.byProject[projectId];
  return e?.kind === "known" && !e.trusted && !(e.root in s.notNow);
};

export function createProjectTrust(services: ProjectTrustServices): ProjectTrustStore {
  /** The latest request per project: an older answer that comes late is ignored. */
  const requests = new Map<string, number>();
  return createStore<ProjectTrustState>()((set, get) => {
    const put = (projectId: string, entry: TrustEntry) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: entry } }));
    const next = (projectId: string) => {
      const n = (requests.get(projectId) ?? 0) + 1;
      requests.set(projectId, n);
      return () => requests.get(projectId) === n;
    };
    return {
      byProject: {},
      notNow: {},
      load(projectId) {
        const current = next(projectId);
        if (!get().byProject[projectId]) put(projectId, { kind: "loading" });
        // A synchronous failure is an answer too: it never breaks the caller (a project open).
        Promise.resolve()
          .then(() => services.status(projectId))
          .then(
            (t) => {
              if (current())
                put(projectId, {
                  kind: "known",
                  trusted: t.trusted,
                  root: t.root,
                  busy: false,
                  error: null,
                });
            },
            (e: unknown) => {
              if (current()) put(projectId, { kind: "error", message: toIpcError(e).message });
            },
          );
      },
      async set(projectId, trusted) {
        const was = get().byProject[projectId];
        if (was?.kind === "known" && was.busy) return isTrusted(was);
        const current = next(projectId);
        if (was?.kind === "known") put(projectId, { ...was, busy: true, error: null });
        try {
          const t = await services.set(projectId, trusted);
          if (current())
            put(projectId, {
              kind: "known",
              trusted: t.trusted,
              root: t.root,
              busy: false,
              error: null,
            });
          return t.trusted;
        } catch (e) {
          const message = toIpcError(e).message;
          const now = get().byProject[projectId];
          if (current())
            put(
              projectId,
              now?.kind === "known"
                ? { ...now, busy: false, error: message }
                : { kind: "error", message },
            );
          return isTrusted(get().byProject[projectId]);
        }
      },
      dismiss(projectId) {
        const e = get().byProject[projectId];
        if (e?.kind !== "known") return;
        set((s) => ({ notNow: { ...s.notNow, [e.root]: true } }));
      },
      forget(projectId) {
        // The request counter stays: an answer for the closed project that comes late is ignored.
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

/** A store without a backend: every project untrusted (views rendered without a host). */
export const NO_TRUST: ProjectTrustStore = createProjectTrust({
  status: () => new Promise(() => undefined),
  set: () => new Promise(() => undefined),
});
