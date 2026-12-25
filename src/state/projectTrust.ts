// Until the backend has answered a project counts as untrusted (the gates show).
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import { latestPerKey, without } from "./perProject";
import type { ProjectTrust } from "../ipc/types";

type Answer = Pick<ProjectTrust, "trusted" | "root">;

interface ProjectTrustServices {
  status(projectId: string): Promise<Answer>;
  set(projectId: string, trusted: boolean): Promise<Answer>;
}

type TrustEntry =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "known"; trusted: boolean; root: string; busy: boolean; error: string | null };

export interface ProjectTrustState {
  byProject: Readonly<Record<string, TrustEntry>>;
  /** Canonical roots, for this session. */
  notNow: Readonly<Record<string, true>>;
  load(projectId: string): void;
  /** True when the state is now `trusted`. */
  set(projectId: string, trusted: boolean): Promise<boolean>;
  dismiss(projectId: string): void;
  /** Takes "Not now" back: the question shows again. */
  ask(projectId: string): void;
  /** Its "Not now" stays for the session. */
  forget(projectId: string): void;
}

export type ProjectTrustStore = StoreApi<ProjectTrustState>;

export const isTrusted = (e: TrustEntry | undefined): boolean => e?.kind === "known" && e.trusted;

export const asksTrust = (s: ProjectTrustState, projectId: string): boolean => {
  const e = s.byProject[projectId];
  return e?.kind === "known" && !e.trusted && !(e.root in s.notNow);
};

export function createProjectTrust(services: ProjectTrustServices): ProjectTrustStore {
  const next = latestPerKey();
  return createStore<ProjectTrustState>()((set, get) => {
    const put = (projectId: string, entry: TrustEntry) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: entry } }));
    return {
      byProject: {},
      notNow: {},
      load(projectId) {
        const current = next(projectId);
        if (!get().byProject[projectId]) put(projectId, { kind: "loading" });
        services.status(projectId).then(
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
      ask(projectId) {
        const e = get().byProject[projectId];
        if (e?.kind === "known") set((s) => ({ notNow: without(s.notNow, e.root) }));
      },
      forget(projectId) {
        // The request counter stays: a late answer for the closed project is ignored.
        next(projectId);
        set((s) => (projectId in s.byProject ? { byProject: without(s.byProject, projectId) } : s));
      },
    };
  });
}
