// The KODARE.md text in Settings (D-107, RV-03): one draft per open project, kept outside the Settings view so that an
// edited, unsaved text survives a Settings tab switch and the Settings view being closed and opened again. A clean
// text is read again whenever the editor is shown (it shows the file as it is); an edited one is kept until Save or
// Reload. The close flow lists an edited draft as unsaved work (Save / Discard / Cancel, like documents); the draft
// is forgotten when its project closes. Since DEC-000040 (`kodare_md`) Settings changes only Kodare's section and
// writes it at once (applySection, then save); the text itself is edited in Documents.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { Baseline, BlockPlan, WriteOutcome } from "../ipc/types";

/** A project's KODARE.md as the Settings view reads and writes it (D-107). */
export interface KodareMdServices {
  /** The file's text and baseline; null when the project has none yet. */
  read(projectId: string): Promise<{ text: string; baseline: Baseline } | null>;
  /** Writes it: against `baseline` (null: created, must not exist yet); a file changed meanwhile is a conflict. */
  write(projectId: string, text: string, baseline: Baseline | null): Promise<WriteOutcome>;
  /**
   * Kodare's section (TASK-000069, J8): what installing it into `text` would do (`managed_block_plan` with the
   * rendered template). Absent: the editor offers no section.
   */
  plan?(projectId: string, text: string, confirmed: boolean): Promise<BlockPlan>;
}

/** Kodare's section as last checked against the draft: the plan, or why it could not be checked. */
export type SectionCheck = { plan: BlockPlan } | { error: string };

/** How long the draft must stay unchanged before Kodare's section is checked again. */
export const SECTION_CHECK_MS = 300;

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
      /** Kodare's section in the draft; null before the first check or without `plan`. */
      section: SectionCheck | null;
    };

export interface KodareMdDraftsState {
  byProject: Readonly<Record<string, MdState>>;
  /** Reads the file unless an edited draft is kept (`force`: read it anyway — Reload). */
  load(projectId: string, force?: boolean): void;
  edit(projectId: string, text: string): void;
  /**
   * Puts Kodare's section into the draft (added or updated; the file is written by Save). `confirmed`: the user saw
   * the preview of replacing a section changed by hand or by a newer Kodare. False when nothing changed (refused, or
   * no `plan`).
   */
  applySection(projectId: string, confirmed?: boolean): Promise<boolean>;
  /** The draft as it would be with Kodare's section replaced (the preview before a confirmation); null: refused. */
  sectionPreview(projectId: string): Promise<string | null>;
  /** Writes the draft against the version read. True when it is saved (or there was nothing to save). */
  save(projectId: string): Promise<boolean>;
  /** The project closed: its draft is dropped. */
  forget(projectId: string): void;
}

export type KodareMdDrafts = StoreApi<KodareMdDraftsState>;

/** The draft's id in the close question's list (unlike any document id). */
export const KODARE_MD_DRAFT_ID = "\0settings:kodare-md";

export const CONFLICT_NOTE =
  "KODARE.md changed on disk since it was read; nothing was written. Check again reads it as it is.";

/** Whether project `projectId` holds an edited, unsaved KODARE.md text. */
export const isUnsaved = (s: MdState | undefined): boolean =>
  s?.kind === "loaded" && s.draft !== s.saved;

export function createKodareMdDrafts(services: KodareMdServices): KodareMdDrafts {
  /** The latest read per project: an older one that answers late is ignored. */
  const reads = new Map<string, number>();
  /** The latest section check per project, and its pending timer. */
  const checks = new Map<string, number>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  return createStore<KodareMdDraftsState>()((set, get) => {
    const put = (projectId: string, state: MdState) =>
      set((s) => ({ byProject: { ...s.byProject, [projectId]: state } }));
    const loaded = (projectId: string) => {
      const s = get().byProject[projectId];
      return s?.kind === "loaded" ? s : null;
    };
    /** Checks Kodare's section against the draft now; a later check wins over an earlier one that answers late. */
    const check = (projectId: string) => {
      const plan = services.plan;
      const s = loaded(projectId);
      if (!plan || !s) return;
      const n = (checks.get(projectId) ?? 0) + 1;
      checks.set(projectId, n);
      const text = s.draft;
      const done = (section: SectionCheck) => {
        const now = loaded(projectId);
        if (checks.get(projectId) === n && now && now.draft === text)
          put(projectId, { ...now, section });
      };
      plan(projectId, text, false).then(
        (p) => done({ plan: p }),
        (e: unknown) => done({ error: toIpcError(e).message }),
      );
    };
    const checkLater = (projectId: string) => {
      if (!services.plan) return;
      clearTimeout(timers.get(projectId));
      timers.set(
        projectId,
        setTimeout(() => {
          timers.delete(projectId);
          check(projectId);
        }, SECTION_CHECK_MS),
      );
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
              section: null,
            });
            check(projectId);
          },
          (e: unknown) => {
            if (current()) put(projectId, { kind: "error", message: toIpcError(e).message });
          },
        );
      },
      edit(projectId, text) {
        const s = loaded(projectId);
        if (s && !s.busy) {
          put(projectId, { ...s, draft: text });
          checkLater(projectId);
        }
      },
      async sectionPreview(projectId) {
        const s = loaded(projectId);
        if (!services.plan || !s) return null;
        return (await services.plan(projectId, s.draft, true)).next;
      },
      async applySection(projectId, confirmed = false) {
        const s = loaded(projectId);
        if (!services.plan || !s || s.busy) return false;
        const text = s.draft;
        let plan: BlockPlan;
        try {
          plan = await services.plan(projectId, text, confirmed);
        } catch (e) {
          const now = loaded(projectId);
          if (now) put(projectId, { ...now, section: { error: toIpcError(e).message } });
          return false;
        }
        const now = loaded(projectId);
        // The text changed meanwhile: the plan is of an older text.
        if (!now || now.draft !== text) return false;
        if (plan.next === null || plan.next === text) {
          put(projectId, { ...now, section: { plan } });
          return false;
        }
        put(projectId, { ...now, draft: plan.next, section: null, note: null });
        check(projectId);
        return true;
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
        checks.delete(projectId);
        clearTimeout(timers.get(projectId));
        timers.delete(projectId);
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
