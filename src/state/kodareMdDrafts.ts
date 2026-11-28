// The KODARE.md text in Settings (D-107, RV-03): one draft per open project, kept outside the Settings view so that an
// edited, unsaved text survives a Settings tab switch and the Settings view being closed and opened again. A clean
// text is read again whenever the editor is shown (it shows the file as it is); an edited one is kept until Save or
// Reload. The close flow lists an edited draft as unsaved work (Save / Discard / Cancel, like documents); the draft
// is forgotten when its project closes.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { Baseline, WriteOutcome } from "../ipc/types";

/** A project's KODARE.md as the Settings view reads and writes it (D-107). */
export interface KodareMdServices {
  /** The file's text and baseline; null when the project has none yet. */
  read(projectId: string): Promise<{ text: string; baseline: Baseline } | null>;
  /** Writes it: against `baseline` (null: created, must not exist yet); a file changed meanwhile is a conflict. */
  write(projectId: string, text: string, baseline: Baseline | null): Promise<WriteOutcome>;
}

export interface MdNote {
  error: boolean;
  text: string;
}

export type MdState =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "loaded";
      saved: string;
      draft: string;
      baseline: Baseline | null;
      busy: boolean;
      note: MdNote | null;
    };

export interface KodareMdDraftsState {
  byProject: Readonly<Record<string, MdState>>;
  /** Reads the file unless an edited draft is kept (`force`: read it anyway — Reload). */
  load(projectId: string, force?: boolean): void;
  edit(projectId: string, text: string): void;
  /** Writes the draft against the version read. True when it is saved (or there was nothing to save). */
  save(projectId: string): Promise<boolean>;
  /** The project closed: its draft is dropped. */
  forget(projectId: string): void;
}

export type KodareMdDrafts = StoreApi<KodareMdDraftsState>;

/** The draft's id in the close question's list (unlike any document id). */
export const KODARE_MD_DRAFT_ID = "\0settings:kodare-md";

export const CONFLICT_NOTE =
  "KODARE.md changed on disk since it was read; nothing was written. Reload shows it as it is (your text here is then replaced).";

/** Whether project `projectId` holds an edited, unsaved KODARE.md text. */
export const isUnsaved = (s: MdState | undefined): boolean =>
  s?.kind === "loaded" && s.draft !== s.saved;

export function createKodareMdDrafts(services: KodareMdServices): KodareMdDrafts {
  /** The latest read per project: an older one that answers late is ignored. */
  const reads = new Map<string, number>();
  return createStore<KodareMdDraftsState>()((set, get) => {
    const put = (projectId: string, state: MdState) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: state } }));
    const loaded = (projectId: string) => {
      const s = get().byProject[projectId];
      return s?.kind === "loaded" ? s : null;
    };
    return {
      byProject: {},
      load(projectId, force = false) {
        const now = get().byProject[projectId];
        if (!force && (isUnsaved(now) || (now?.kind === "loaded" && now.busy))) return;
        const n = (reads.get(projectId) ?? 0) + 1;
        reads.set(projectId, n);
        put(projectId, { kind: "loading" });
        const current = () => reads.get(projectId) === n;
        services.read(projectId).then(
          (file) => {
            if (!current()) return;
            const text = file?.text ?? "";
            put(projectId, {
              kind: "loaded",
              saved: text,
              draft: text,
              baseline: file?.baseline ?? null,
              busy: false,
              note: null,
            });
          },
          (e: unknown) => {
            if (current()) put(projectId, { kind: "error", message: toIpcError(e).message });
          },
        );
      },
      edit(projectId, text) {
        const s = loaded(projectId);
        if (s && !s.busy) put(projectId, { ...s, draft: text });
      },
      async save(projectId) {
        const s = loaded(projectId);
        if (!s) return true;
        if (s.busy) return false;
        if (s.draft === s.saved) return true;
        const text = s.draft;
        put(projectId, { ...s, busy: true, note: null });
        const settle = (patch: Partial<Extract<MdState, { kind: "loaded" }>>) => {
          const after = loaded(projectId);
          if (after) put(projectId, { ...after, busy: false, ...patch });
        };
        try {
          const outcome = await services.write(projectId, text, s.baseline);
          if (outcome.kind === "saved") {
            settle({
              saved: text,
              baseline: outcome.baseline,
              note: { error: false, text: "Saved." },
            });
            return true;
          }
          settle({ note: { error: true, text: CONFLICT_NOTE } });
          return false;
        } catch (e) {
          settle({
            note: { error: true, text: `Could not save KODARE.md: ${toIpcError(e).message}` },
          });
          return false;
        }
      },
      forget(projectId) {
        reads.delete(projectId);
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
