// The answer form's drafts (T-M7-04; REQ-DEC-06, -16, D-163): what the user filled in per decision, kept in memory
// while the page lives — a tab switch keeps it; nothing is written to disk until the user confirms and saves
// (provisional, D-186). One store per page, keyed like the decisions store's details.
//
// A draft starts on the user's first change (or "Correct answer"): from the decision as shown, with `expected` — the
// decision file's hash and the active answer version with its hash — fixed then, so a save refuses when anything
// changed on disk meanwhile (the backend's check). A first answer starts empty, or from Claude's open proposal (auto
// mode's suggestion, §7.3, with its hash as `proposalSha256`); a correction from the active answer.
//
// Saving: `confirm` (only when the form is complete) → `save` calls `decision_answer` once; the draft is locked while
// it runs. Answered → `saved` (the view shows it at once, before the watcher's update); anything else → `failure`, the
// input kept: `rebase` takes the decision as it is now (Reload).
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../../../ipc/errors";
import type {
  DecisionAnswerExpected,
  DecisionAnswerForm,
  DecisionAnswerOutcome,
  DecisionDetail,
} from "../../../ipc/types";
import { checkForm, checkNote, toAnswers, valuesFrom, type FormValues } from "./answerRules";
import { activeVersion } from "./render";
import { detailKey } from "../../../state/decisions";

export interface DraftServices {
  answer(
    projectId: string,
    decisionId: string,
    form: DecisionAnswerForm,
    expected: DecisionAnswerExpected,
  ): Promise<DecisionAnswerOutcome>;
}

export type DraftPhase = "edit" | "confirm" | "saving" | "saved";

/** A save that wrote nothing: the backend's outcome, or the call itself failed. */
export type DraftFailure =
  Exclude<DecisionAnswerOutcome, { kind: "answered" }> | { kind: "error"; message: string };

export interface Draft {
  /** A first answer, or a correction of the active one (D-163). */
  mode: "answer" | "correct";
  values: FormValues;
  /** A correction's reason (the answer's `note`); optional. */
  note: string;
  expected: DecisionAnswerExpected;
  /** The proposal the form was filled from (auto mode's suggestion). */
  proposalSha256: string | null;
  phase: DraftPhase;
  /** The user tried to go on with questions missing: the "Required" hints show as errors. */
  tried: boolean;
  failure: DraftFailure | null;
  /** What was saved (phase `saved`). */
  saved: { version: number; file: string } | null;
}

export interface DraftsState {
  drafts: Readonly<Record<string, Draft>>;
  /** The draft of a decision, or the one a form opened now would start with (not stored). */
  draftFor(projectId: string, detail: DecisionDetail, mode?: Draft["mode"]): Draft | null;
  /** Starts (or keeps) a decision's draft and returns it: the form's first change, "Correct answer". */
  start(projectId: string, detail: DecisionDetail, mode: Draft["mode"]): Draft | null;
  /** Changes a started draft. */
  update(projectId: string, decisionId: string, change: (d: Draft) => Partial<Draft>): void;
  /** Review: the confirmation step when the form is complete; otherwise marks the missing questions. Answers whether
   * the confirmation opened. */
  confirm(projectId: string, detail: DecisionDetail): boolean;
  /** Back from the confirmation, or a failure dismissed. */
  back(projectId: string, decisionId: string): void;
  /** Saves the confirmed draft (`decision_answer`, once). */
  save(projectId: string, detail: DecisionDetail): Promise<DecisionAnswerOutcome | null>;
  /** After a failure: the decision as shown now becomes the draft's base; the input stays. */
  rebase(projectId: string, detail: DecisionDetail): void;
  /** Drops the draft (a correction cancelled, a saved answer shown). */
  discard(projectId: string, decisionId: string): void;
}

export type DraftsStore = StoreApi<DraftsState>;

/** What the form opens with for `detail`: the hashes it is based on. */
export function expectedOf(detail: DecisionDetail): DecisionAnswerExpected {
  const active = activeVersion(detail);
  return {
    decisionSha256: detail.sha256 ?? "",
    activeVersion: active?.version ?? null,
    activeSha256: active?.sha256 ?? null,
  };
}

/** A fresh draft for `detail` in `mode`; null when it cannot be answered (no valid decision file). */
export function freshDraft(detail: DecisionDetail, mode: Draft["mode"]): Draft | null {
  const f = detail.decision;
  if (!f || !detail.sha256) return null;
  const proposal =
    mode === "answer" && detail.proposal?.state === "open" && detail.proposal.proposal
      ? detail.proposal
      : null;
  const answers =
    mode === "correct"
      ? (activeVersion(detail)?.answer?.answers ?? null)
      : (proposal?.proposal?.answers ?? null);
  return {
    mode,
    values: valuesFrom(f, answers),
    note: "",
    expected: expectedOf(detail),
    proposalSha256: proposal?.sha256 ?? null,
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
      draftFor(projectId, detail, mode = "answer") {
        return get().drafts[detailKey(projectId, detail.id)] ?? freshDraft(detail, mode);
      },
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
          get().draftFor(projectId, detail)?.mode ?? "answer",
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
        if (d.proposalSha256) form.proposalSha256 = d.proposalSha256;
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
          // Answered meanwhile: the user's input becomes a correction of that answer (D-163).
          mode: answered ? "correct" : "answer",
          expected: expectedOf(detail),
          proposalSha256: !answered && detail.proposal?.state === "open" ? d.proposalSha256 : null,
          phase: "edit",
          failure: null,
        });
      },
      discard(projectId, decisionId) {
        put(detailKey(projectId, decisionId), undefined);
      },
    };
  });
}

/** A decision with input the user has not saved (T-M7-07). */
export interface UnsentDraft {
  projectId: string;
  decisionId: string;
  mode: Draft["mode"];
}

/** The drafts holding input not saved yet (every one not `saved`), by project and ID: named in the close question
 * (T-M7-07). */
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
