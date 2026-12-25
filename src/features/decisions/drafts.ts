// No answer is written until the user confirms and saves. `expected` is fixed when a
// draft starts, so a save is refused when anything changed on disk meanwhile. A failed save keeps
// the input.
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../../ipc/errors";
import type {
  DecisionAnswerExpected,
  DecisionAnswerForm,
  DecisionAnswerOutcome,
  DecisionDetail,
} from "../../ipc/types";
import {
  checkForm,
  checkNote,
  EMPTY_VALUE,
  idRecord,
  toAnswers,
  valuesFrom,
  type FormValues,
  type QuestionValue,
} from "./answerRules";
import { activeVersion } from "./render";
import { detailKey } from "../../state/decisions";
import { isRecord } from "../../state/keptView";

export interface DraftServices {
  answer(
    projectId: string,
    decisionId: string,
    form: DecisionAnswerForm,
    expected: DecisionAnswerExpected,
  ): Promise<DecisionAnswerOutcome>;
}

export type DraftPhase = "edit" | "confirm" | "saving" | "saved";

/** The backend's outcome, or the call itself failed. */
export type DraftFailure =
  Exclude<DecisionAnswerOutcome, { kind: "answered" }> | { kind: "error"; message: string };

export interface Draft {
  /** A first answer, or a correction of the active one. */
  mode: "answer" | "correct";
  values: FormValues;
  /** A correction's reason (the answer's `note`); optional. */
  note: string;
  expected: DecisionAnswerExpected;
  phase: DraftPhase;
  /** The user tried to go on with questions missing: the questions show it. */
  tried: boolean;
  failure: DraftFailure | null;
  saved: { version: number; file: string } | null;
}

type KeptDraft = Pick<Draft, "mode" | "values" | "note" | "expected">;

const text = (v: unknown): string => (typeof v === "string" ? v : "");
const isHash = (v: unknown): v is string | null => v === null || typeof v === "string";

function keptValue(v: unknown): QuestionValue {
  if (!isRecord(v)) return EMPTY_VALUE;
  return {
    options: Array.isArray(v.options) ? v.options.filter((o) => typeof o === "string") : [],
    other: v.other === true,
    otherText: text(v.otherText),
    text: text(v.text),
    comment: text(v.comment),
    commentOpen: v.commentOpen === true,
  };
}

function keptDraft(saved: unknown): Draft | null {
  if (!isRecord(saved) || !isRecord(saved.values) || !isRecord(saved.expected)) return null;
  const { decisionSha256, activeVersion: version, activeSha256 } = saved.expected;
  if (typeof decisionSha256 !== "string" || !isHash(activeSha256)) return null;
  if (version !== null && typeof version !== "number") return null;
  const values: FormValues = idRecord();
  for (const [id, v] of Object.entries(saved.values)) values[id] = keptValue(v);
  return {
    mode: saved.mode === "correct" ? "correct" : "answer",
    values,
    note: text(saved.note),
    expected: { decisionSha256, activeVersion: version, activeSha256 },
    phase: "edit",
    tried: false,
    failure: null,
    saved: null,
  };
}

export interface DraftsState {
  drafts: Readonly<Record<string, Draft>>;
  /** Starts (or keeps) a decision's draft. */
  start(projectId: string, detail: DecisionDetail, mode: Draft["mode"]): Draft | null;
  update(projectId: string, decisionId: string, change: (d: Draft) => Partial<Draft>): void;
  /**
   * Marks the missing questions when the form is not complete. Returns whether the confirmation
   * opened.
   */
  confirm(projectId: string, detail: DecisionDetail): boolean;
  /** From the confirmation, or a failure dismissed. */
  back(projectId: string, decisionId: string): void;
  /** Calls `decision_answer` once. */
  save(projectId: string, detail: DecisionDetail): Promise<DecisionAnswerOutcome | null>;
  /** After a failure: the decision as shown now becomes the draft's base; the input stays. */
  rebase(projectId: string, detail: DecisionDetail): void;
  discard(projectId: string, decisionId: string): void;
  /** A closed project's; its id is never used again. */
  forget(projectId: string): void;
  /** What a restart keeps of each unsaved one, by decision. */
  keep(projectId: string): Record<string, KeptDraft>;
  /** A draft the user has started meanwhile stays. */
  restore(projectId: string, saved: unknown): void;
}

export type DraftsStore = StoreApi<DraftsState>;

/** The hashes the form is based on. */
function expectedOf(detail: DecisionDetail): DecisionAnswerExpected {
  const active = activeVersion(detail);
  return {
    decisionSha256: detail.sha256 ?? "",
    activeVersion: active?.version ?? null,
    activeSha256: active?.sha256 ?? null,
  };
}

/** Null when it cannot be answered (no valid decision file). */
export function freshDraft(detail: DecisionDetail, mode: Draft["mode"]): Draft | null {
  const f = detail.decision;
  if (!f || !detail.sha256) return null;
  const answers = mode === "correct" ? (activeVersion(detail)?.answer?.answers ?? null) : null;
  return {
    mode,
    values: valuesFrom(f, answers),
    note: "",
    expected: expectedOf(detail),
    phase: "edit",
    tried: false,
    failure: null,
    saved: null,
  };
}

export function createDecisionDrafts(services: DraftServices): DraftsStore {
  return createStore<DraftsState>()((set, get) => {
    const put = (key: string, d: Draft | undefined) =>
      set((s) => {
        const drafts = { ...s.drafts };
        if (d) drafts[key] = d;
        else delete drafts[key];
        return { drafts };
      });
    return {
      drafts: {},
      start(projectId, detail, mode) {
        const key = detailKey(projectId, detail.id);
        const held = get().drafts[key];
        if (held && held.mode === mode) return held;
        const d = freshDraft(detail, mode);
        if (d) put(key, d);
        return d;
      },
      update(projectId, decisionId, change) {
        const key = detailKey(projectId, decisionId);
        const d = get().drafts[key];
        if (!d || d.phase === "saving" || d.phase === "saved") return;
        put(key, { ...d, ...change(d) });
      },
      confirm(projectId, detail) {
        const f = detail.decision;
        const d = get().start(
          projectId,
          detail,
          get().drafts[detailKey(projectId, detail.id)]?.mode ?? "answer",
        );
        if (!f || !d || d.phase !== "edit") return false;
        const ok = checkForm(f, d.values).ok && checkNote(d.note) === null;
        put(detailKey(projectId, detail.id), {
          ...d,
          tried: true,
          phase: ok ? "confirm" : "edit",
        });
        return ok;
      },
      back(projectId, decisionId) {
        const key = detailKey(projectId, decisionId);
        const d = get().drafts[key];
        if (!d || d.phase === "saving") return;
        put(key, { ...d, phase: d.phase === "saved" ? "saved" : "edit", failure: null });
      },
      async save(projectId, detail) {
        const key = detailKey(projectId, detail.id);
        const d = get().drafts[key];
        const f = detail.decision;
        if (!d || !f || d.phase !== "confirm") return null;
        put(key, { ...d, phase: "saving", failure: null });
        const form: DecisionAnswerForm = { answers: toAnswers(f, d.values) };
        if (d.mode === "correct" && d.note.trim() !== "") form.note = d.note;
        let outcome: DecisionAnswerOutcome;
        try {
          outcome = await services.answer(projectId, detail.id, form, d.expected);
        } catch (e: unknown) {
          const now = get().drafts[key];
          if (now)
            put(key, {
              ...now,
              phase: "edit",
              failure: { kind: "error", message: toIpcError(e).message },
            });
          return null;
        }
        const now = get().drafts[key];
        if (!now) return outcome;
        if (outcome.kind === "answered")
          put(key, {
            ...now,
            phase: "saved",
            saved: { version: outcome.answerVersion, file: outcome.answerFile },
          });
        else put(key, { ...now, phase: "edit", failure: outcome });
        return outcome;
      },
      rebase(projectId, detail) {
        const key = detailKey(projectId, detail.id);
        const d = get().drafts[key];
        if (!d) return;
        const answered = activeVersion(detail) !== null;
        put(key, {
          ...d,
          // Answered meanwhile: the user's input becomes a correction of that answer.
          mode: answered ? "correct" : "answer",
          expected: expectedOf(detail),
          phase: "edit",
          failure: null,
        });
      },
      keep(projectId) {
        const prefix = detailKey(projectId, "");
        return Object.fromEntries(
          Object.entries(get().drafts)
            .filter(([key, d]) => key.startsWith(prefix) && d.phase !== "saved")
            .map(([key, { mode, values, note, expected }]) => [
              key.slice(prefix.length),
              { mode, values, note, expected },
            ]),
        );
      },
      restore(projectId, saved) {
        if (!isRecord(saved)) return;
        for (const [id, value] of Object.entries(saved)) {
          const d = keptDraft(value);
          const key = detailKey(projectId, id);
          if (d && !get().drafts[key]) put(key, d);
        }
      },
      discard(projectId, decisionId) {
        put(detailKey(projectId, decisionId), undefined);
      },
      forget(projectId) {
        const prefix = detailKey(projectId, "");
        set((s) => ({
          drafts: Object.fromEntries(
            Object.entries(s.drafts).filter(([k]) => !k.startsWith(prefix)),
          ),
        }));
      },
    };
  });
}

export interface UnsentDraft {
  projectId: string;
  decisionId: string;
  mode: Draft["mode"];
}

/** Every draft not `saved`: named in the close question. */
export function unsentDrafts(drafts: Readonly<Record<string, Draft>>): UnsentDraft[] {
  return Object.entries(drafts)
    .filter(([, d]) => d.phase !== "saved")
    .map(([key, d]) => {
      const at = key.indexOf("\n");
      return { projectId: key.slice(0, at), decisionId: key.slice(at + 1), mode: d.mode };
    })
    .sort((a, b) =>
      a.projectId === b.projectId
        ? a.decisionId.localeCompare(b.decisionId)
        : a.projectId.localeCompare(b.projectId),
    );
}
