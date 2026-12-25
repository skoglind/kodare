// The derived state is camelCase; the embedded file models keep the files' snake_case names. Every string from a
// decision file is untrusted text: never shown as HTML.

import type { TaskStatus } from "./tasks";

export type DecisionCategory =
  | "product"
  | "architecture"
  | "security"
  | "data_model"
  | "persistence"
  | "interface"
  | "dependency"
  | "compatibility"
  | "requirements"
  | "maintenance"
  | "other";
export type DecisionPriority = "blocking" | "normal";
export type DecisionStatus = "pending" | "answered" | "superseded" | "withdrawn" | "invalid";
/** What a superseded or withdrawn decision was. */
export type DecisionWas = "pending" | "answered";
export type AnsweredBy = "user" | "claude_auto";
/**
 * `chat`: the user's, recorded by `kodare-decision answer`. `external`: no Kodare record on this machine.
 * `answeredBy` alone is never shown as provenance.
 */
export type Provenance = "kodare" | "chat" | "external";
export type AnswerVersionState = "active" | "replaced" | "invalid";
type ProposalStatus = "open" | "accepted" | "not_used" | "invalid";
export type DecisionReasonCode =
  | "decision_file"
  | "duplicate_id"
  | "no_decision"
  | "invalid_answer"
  | "orphan_versions"
  | "decision_edited"
  | "archived";
export type DecisionWarningCode =
  "unknown_supersedes" | "unknown_related" | "unknown_superseded_by";
type DecisionFileKind = "decision" | "answer" | "closed" | "proposed" | "used";
export type DecisionFileStatus =
  | "valid"
  | "active"
  | "replaced"
  | "open"
  | "accepted"
  | "not_used"
  | "applied"
  | "invalid"
  | "orphan"
  | "incomplete"
  | "ignored";
export type DecisionFileReason =
  | "not_regular"
  | "unreadable"
  | "no_decision"
  | "decision_invalid"
  | "decision_incomplete"
  | "duplicate_id"
  | "archived";

/** `code` is stable. */
export interface DecisionProblem {
  code: string;
  /** `questions[2].options[1].id`; empty for the whole file. */
  path: string;
  message: string;
  line: number | null;
  column: number | null;
}

export interface DecisionFileLink {
  path: string;
  line?: number;
  note?: string;
}

export interface DecisionOption {
  id: string;
  label: string;
  description?: string;
  preview?: { kind: "markdown" | "code"; language?: string; content: string };
}

interface DecisionQuestionBase {
  id: string;
  header: string;
  prompt: string;
  required: boolean;
}
export type DecisionQuestion = DecisionQuestionBase &
  (
    | { type: "single" | "yes_no"; options: DecisionOption[]; allow_other: boolean }
    | {
        type: "multiple";
        options: DecisionOption[];
        allow_other: boolean;
        min_select: number;
        max_select: number;
      }
    | { type: "text"; multiline: boolean; max_length: number; placeholder?: string }
  );

export interface DecisionFile {
  schema_version: number;
  id: string;
  created_at: string;
  title: string;
  category: DecisionCategory;
  priority: DecisionPriority;
  blocking: string[];
  context: {
    description: string;
    why_human_input: string;
    impact: string;
    task_id?: string;
    alternatives?: string;
    files: DecisionFileLink[];
  };
  questions: DecisionQuestion[];
  recommendation: {
    question_id: string;
    option_ids?: string[];
    text?: string;
    rationale: string;
  }[];
  supersedes: string[];
  related: string[];
  requires_human: boolean;
}

export interface DecisionQuestionAnswer {
  question_id: string;
  option_ids?: string[];
  other_text?: string;
  text?: string;
  comment?: string;
}

export interface DecisionAnswerFile {
  schema_version: number;
  decision_id: string;
  decision_sha256: string;
  answered_at: string;
  answer_version: number;
  replaces_sha256?: string;
  answered_by: AnsweredBy;
  proposal_sha256?: string;
  countdown_seconds?: number;
  answers: DecisionQuestionAnswer[];
  note?: string;
  /** The user's own words, of an answer given in the chat. */
  x_said_in_chat?: string;
}

export interface AnswerVersion {
  version: number;
  file: string;
  sha256: string | null;
  state: AnswerVersionState;
  answeredBy: AnsweredBy | null;
  answeredAt: string | null;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  answer: DecisionAnswerFile | null;
}

export interface DecisionProposal {
  file: string;
  sha256: string | null;
  state: ProposalStatus;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  proposal: {
    schema_version: number;
    decision_id: string;
    decision_sha256: string;
    proposed_at: string;
    answers: DecisionQuestionAnswer[];
    rationale?: string;
  } | null;
}

export interface DecisionClosure {
  file: string;
  sha256: string | null;
  applied: boolean;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  closure: {
    schema_version: number;
    decision_id: string;
    decision_sha256: string;
    closed_at: string;
    status: "withdrawn" | "superseded";
    superseded_by?: string;
    reason?: string;
  } | null;
}

/** Current when it names the active answer version. */
export interface DecisionUsed {
  file: string;
  sha256: string | null;
  current: boolean;
  answerVersion: number | null;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  used: {
    schema_version: number;
    decision_id: string;
    decision_sha256: string;
    answer_sha256: string;
    used_at: string;
    note?: string;
  } | null;
}

export interface DecisionFileState {
  name: string;
  decisionId: string | null;
  kind: DecisionFileKind | null;
  version: number | null;
  status: DecisionFileStatus;
  sha256: string | null;
  problems: DecisionProblem[];
  reasons: DecisionFileReason[];
  detail: string | null;
}

export interface DecisionsUnavailable {
  reason: "aiWorkspace" | "noFolder" | "unreadable";
  detail: string | null;
}

export interface DecisionCounts {
  pending: number;
  /** Pending ones of priority `blocking`. */
  blocking: number;
  answered: number;
  superseded: number;
  withdrawn: number;
  invalid: number;
  /** Being written (younger than 2 s): not reported invalid. */
  incomplete: number;
  /** Listed by `decisions_archived`, not in `entries`. */
  archived: number;
}

/** Without question bodies. */
export interface DecisionEntry {
  id: string;
  status: DecisionStatus;
  was: DecisionWas | null;
  sha256: string | null;
  title: string | null;
  category: DecisionCategory | null;
  priority: DecisionPriority | null;
  createdAt: string | null;
  blockedTasks: string[];
  unansweredRequired: number | null;
  activeVersion: number | null;
  versions: number;
  answeredBy: AnsweredBy | null;
  /** The active version's. */
  provenance: Provenance | null;
  editedAfterSeen: boolean;
  lastEventAt: string | null;
  reasons: DecisionReasonCode[];
  warnings: number;
  /** Versions saved in Kodare for this file that are missing or changed. */
  recordedAnswersLost: number;
  /** On its active answer. */
  used: boolean;
  /** Read-only. */
  archived: boolean;
}

export interface DecisionsSummary {
  /** Grows with every change; a detail older than the summary is stale. */
  revision: number;
  unavailable: DecisionsUnavailable | null;
  counts: DecisionCounts;
  /** Pending first (blocking, then oldest), then the rest newest event first. */
  entries: DecisionEntry[];
}

/** `id`: the session id. */
export interface DecisionsUpdate {
  id: string;
  summary: DecisionsSummary;
}

/** Pass `sha256` back when answering. */
export interface DecisionDetail {
  revision: number;
  id: string;
  status: DecisionStatus;
  was: DecisionWas | null;
  file: string | null;
  sha256: string | null;
  title: string | null;
  category: DecisionCategory | null;
  priority: DecisionPriority | null;
  createdAt: string | null;
  requiresHuman: boolean;
  blockedTasks: string[];
  unansweredRequired: number | null;
  activeVersion: number | null;
  answers: AnswerVersion[];
  proposal: DecisionProposal | null;
  closure: DecisionClosure | null;
  used: DecisionUsed | null;
  /** Read-only, no correction. */
  archived: boolean;
  supersededBy: string[];
  supersedes: string[];
  related: string[];
  referencedBy: string[];
  reasons: { code: DecisionReasonCode; files: string[] }[];
  warnings: { code: DecisionWarningCode; id: string }[];
  editedAfterSeen: boolean;
  firstSeen: string | null;
  lastEventAt: string | null;
  decision: DecisionFile | null;
  /** One per entry of `answers`, same order. */
  provenance: { version: number; provenance: Provenance; recordedAt: string | null }[];
  /** `context.files` paths that do not exist in the project. */
  missingFiles: string[];
  /**
   * Versions this machine recorded for the current file that are gone (`changed: false`) or hold other bytes,
   * ascending.
   */
  recordedAnswersLost: { version: number; file: string; recordedAt: string; changed: boolean }[];
  files: DecisionFileState[];
}

export interface DecisionAnswerForm {
  answers: DecisionQuestionAnswer[];
  /** The reason for a correction, Markdown. */
  note?: string | null;
}

/**
 * What the form was opened with; both answer fields null for a first answer. Anything else on disk refuses with
 * nothing written.
 */
export interface DecisionAnswerExpected {
  decisionSha256: string;
  activeVersion: number | null;
  activeSha256: string | null;
}

export type DecisionAnswerOutcome =
  | {
      kind: "answered";
      decisionId: string;
      /** `DEC-NNNNNN.answer.yaml` or `.answer.<n>.yaml`. */
      answerFile: string;
      answerVersion: number;
    }
  /** Another project's AI workspace or lock, not `ok`, or no `decisions/`. */
  | { kind: "gate"; message: string }
  /** The decision or the active answer is not what was shown. */
  | { kind: "changed"; message: string }
  | { kind: "answeredMeanwhile"; message: string; activeVersion: number | null }
  | { kind: "correctedMeanwhile"; message: string; activeVersion: number | null }
  /** Missing, invalid, withdrawn or superseded. */
  | { kind: "notAnswerable"; message: string; status: DecisionStatus | null }
  | { kind: "invalid"; problems: DecisionProblem[] }
  | { kind: "io"; message: string };

export interface DesktopNote {
  projectId: string;
  decisionId: string;
  title: string | null;
  blocking: boolean;
  /** When it is not the active one. */
  project: string | null;
}

export interface Untold {
  /** A picture's: its name, in wire form. */
  id: string;
  /** Of a decision's answer or a picture's verdict; 1 for a task. */
  version: number;
  /** Of a task whose status the user set; null: it was sent back. */
  moved: { from: TaskStatus; to: TaskStatus } | null;
}

/** As much of it as a view needs. */
export type UntoldId = Pick<Untold, "id" | "version">;
