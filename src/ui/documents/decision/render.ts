// Words and derived facts for the decision view and the decision history (T-M7-03): plain-language labels for the
// protocol's states, provenance per D-159, what each question asks for, the recommendation and the answer per question,
// and History's filter, sort and search. Every string from a decision file is untrusted: callers show it as text
// (`visible`) or through the inert Markdown renderer (DecisionMarkdown.tsx), never as HTML.
import type {
  AnswerVersion,
  DecisionCategory,
  DecisionDetail,
  DecisionEntry,
  DecisionFile,
  DecisionFileStatus,
  DecisionQuestion,
  DecisionQuestionAnswer,
  DecisionStatus,
  Provenance,
} from "../../../ipc/types";
import { visible } from "../../../widgets/git/visible";

export { visible };

/** A decision's status in plain words. */
export function statusText(status: DecisionStatus): string {
  switch (status) {
    case "pending":
      return "Waiting for you";
    case "answered":
      return "Answered";
    case "superseded":
      return "Superseded";
    case "withdrawn":
      return "Withdrawn by Claude";
    case "invalid":
      return "Invalid file";
  }
}

/** The status with a closed decision's sub-state ("Withdrawn by Claude · was answered"). */
export function fullStatusText(status: DecisionStatus, was: "pending" | "answered" | null): string {
  const base = statusText(status);
  if ((status === "superseded" || status === "withdrawn") && was !== null)
    return `${base} · was ${was === "pending" ? "still open" : "answered"}`;
  return base;
}

export const CATEGORY_TEXT: Record<DecisionCategory, string> = {
  product: "Product",
  architecture: "Architecture",
  security: "Security",
  data_model: "Data model",
  persistence: "Persistence",
  interface: "Interface",
  dependency: "Dependency",
  compatibility: "Compatibility",
  requirements: "Requirements",
  maintenance: "Maintenance",
  other: "Other",
};

/** An ISO 8601 time in the local form ("28 Nov 2026, 15:20"); the text itself when it does not parse. */
export function dateText(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return visible(iso);
  return new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

/** The provenance of an answer version in words (D-159, protocol §8). `countdown`: an auto answer's seconds. */
export function provenanceText(
  provenance: Provenance | null,
  answeredBy: AnswerVersion["answeredBy"],
  countdown?: number,
): { label: string; explain: string | null; kind: "kodare" | "auto" | "external" } {
  if (provenance === "kodare") {
    if (answeredBy === "claude_auto")
      return {
        label: "Answered automatically by Claude Code",
        explain:
          countdown !== undefined
            ? `Claude's proposal was accepted after a ${countdown} s countdown nobody stopped.`
            : "Claude's proposal was accepted after the countdown.",
        kind: "auto",
      };
    return { label: "Answered in Kodare", explain: null, kind: "kodare" };
  }
  return {
    label: "External — no Kodare record on this machine",
    explain:
      "Written by hand or by an agent, or answered in Kodare on another machine or in another copy of the project.",
    kind: "external",
  };
}

/** What a question asks for ("Choose one", "Choose 1–2", "Yes or no", "Free text, up to 200 characters"). */
export function questionKind(q: DecisionQuestion): string {
  switch (q.type) {
    case "single":
      return q.allow_other ? "Choose one, or write your own" : "Choose one";
    case "yes_no":
      return q.allow_other ? "Yes or no, or write your own" : "Yes or no";
    case "multiple": {
      const n = q.options.length;
      const range =
        q.min_select === q.max_select
          ? `Choose ${q.min_select}`
          : q.max_select >= n && q.min_select <= 1
            ? q.min_select === 0
              ? "Choose any"
              : "Choose one or more"
            : `Choose ${q.min_select}–${q.max_select}`;
      return q.allow_other ? `${range}, or write your own` : range;
    }
    case "text":
      // The protocol's default (16384) is no limit worth naming.
      return `${q.multiline ? "Free text, several lines" : "Free text, one line"}${q.max_length < 16384 ? `, up to ${q.max_length} characters` : ""}`;
  }
}

/** A question's options (a `yes_no` without options gets Yes / No). */
export function optionsOf(q: DecisionQuestion) {
  if (q.type === "text") return [];
  if (q.type === "yes_no" && q.options.length === 0)
    return [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ];
  return q.options;
}

/** Claude's recommendation for a question, if any. */
export const recommendationFor = (d: DecisionFile, questionId: string) =>
  d.recommendation.find((r) => r.question_id === questionId) ?? null;

/** The answer of version `a` to a question, if any. */
export const answerFor = (
  a: AnswerVersion | null,
  questionId: string,
): DecisionQuestionAnswer | null =>
  a?.answer?.answers.find((x) => x.question_id === questionId) ?? null;

/** The active answer version, if any. */
export const activeVersion = (d: DecisionDetail): AnswerVersion | null =>
  d.answers.find((a) => a.state === "active") ?? null;

/** Answer versions for the history: the active one first, then the rest newest first. */
export function versionsInOrder(d: DecisionDetail): AnswerVersion[] {
  return [...d.answers].sort((a, b) => {
    if (a.state === "active") return -1;
    if (b.state === "active") return 1;
    return b.version - a.version;
  });
}

/** A version's provenance entry (D-159; `detail.provenance` is in the order of `detail.answers`). */
export function provenanceOf(d: DecisionDetail, a: AnswerVersion): Provenance | null {
  return d.provenance.find((p) => p.version === a.version)?.provenance ?? null;
}

/** A file's state in the decisions folder in words (invalid decisions list every file). */
export function fileStatusText(s: DecisionFileStatus): string {
  switch (s) {
    case "valid":
      return "valid";
    case "active":
      return "active answer";
    case "replaced":
      return "replaced answer";
    case "open":
      return "open proposal";
    case "accepted":
      return "accepted proposal";
    case "not_used":
      return "proposal not used";
    case "applied":
      return "applied";
    case "invalid":
      return "invalid";
    case "orphan":
      return "no decision for it";
    case "incomplete":
      return "being written — checked again shortly";
    case "ignored":
      return "ignored";
  }
}

// ---- History ----------------------------------------------------------------------------------------------------

export type HistoryFilter = "open" | "answered" | "all";
/** "waiting": the open decisions first, blocking ones first, oldest first (the Inbox window's order, T-M7-06); then
 * the rest newest first. */
export type HistorySort = "waiting" | "newest" | "oldest";

export function inFilter(e: DecisionEntry, f: HistoryFilter): boolean {
  if (f === "all") return true;
  if (f === "open") return e.status === "pending";
  return e.status === "answered";
}

/** The date History sorts by: the last event (an answer, a closure), else the creation. */
export const historyDate = (e: DecisionEntry): string | null => e.lastEventAt ?? e.createdAt;

export function sortEntries(entries: DecisionEntry[], sort: HistorySort): DecisionEntry[] {
  const time = (e: DecisionEntry) => {
    const t = Date.parse(historyDate(e) ?? "");
    return Number.isNaN(t) ? 0 : t;
  };
  const newest = (a: DecisionEntry, b: DecisionEntry) =>
    time(b) - time(a) || b.id.localeCompare(a.id);
  const oldest = (a: DecisionEntry, b: DecisionEntry) =>
    time(a) - time(b) || a.id.localeCompare(b.id);
  if (sort !== "waiting") return [...entries].sort(sort === "newest" ? newest : oldest);
  const rank = (e: DecisionEntry) =>
    e.status !== "pending" ? 2 : e.priority === "blocking" ? 0 : 1;
  return [...entries].sort((a, b) => {
    const r = rank(a) - rank(b);
    if (r !== 0) return r;
    return rank(a) === 2 ? newest(a, b) : oldest(a, b);
  });
}

/** The decisions still waiting for an answer, blocking first then oldest ("Waiting first"), without `except` (the one
 * just answered, which the summary may still list as pending): "Next waiting decision" (T-INV-48, WB-25). */
export function waitingAfter(entries: DecisionEntry[], except: string | null): DecisionEntry[] {
  return sortEntries(
    entries.filter((e) => e.status === "pending" && e.id !== except),
    "waiting",
  );
}

/** The words an entry is found by without its full text: id, title, status, category, blocked tasks. */
export function entryText(e: DecisionEntry): string {
  return [
    e.id,
    e.title ?? "",
    statusText(e.status),
    e.category ? CATEGORY_TEXT[e.category] : "",
    ...e.blockedTasks,
  ].join("\n");
}

/** A decision's full text for History's search: the decision, its questions and options, every answer version
 * (answers, comments, notes), the proposal and the closure. */
export function detailText(d: DecisionDetail): string {
  const out: string[] = [d.id, d.title ?? ""];
  const f = d.decision;
  if (f) {
    const c = f.context;
    out.push(c.description, c.why_human_input, c.impact, c.alternatives ?? "", c.task_id ?? "");
    for (const file of c.files) out.push(file.path, file.note ?? "");
    for (const q of f.questions) {
      out.push(q.header, q.prompt);
      for (const o of optionsOf(q))
        out.push(o.label, "description" in o ? (o.description ?? "") : "");
    }
    for (const r of f.recommendation) out.push(r.rationale, r.text ?? "");
  }
  for (const a of d.answers) {
    out.push(a.answer?.note ?? "");
    for (const x of a.answer?.answers ?? []) {
      out.push(x.text ?? "", x.other_text ?? "", x.comment ?? "");
      const q = f?.questions.find((q) => q.id === x.question_id);
      for (const id of x.option_ids ?? [])
        out.push(q ? (optionsOf(q).find((o) => o.id === id)?.label ?? id) : id);
    }
  }
  out.push(d.proposal?.proposal?.rationale ?? "", d.closure?.closure?.reason ?? "");
  return out.join("\n");
}

/** Whether every word of `query` occurs in `text` (case-insensitive). */
export function matches(text: string, query: string): boolean {
  const hay = text.toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/** Whether a `context.files` path may be opened: relative to the project root, `/`-separated, no empty, `.` or `..`
 * component (the protocol's rule, §4.2; the backend's path guard checks it again). */
export function projectPath(path: string): boolean {
  return (
    path !== "" &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(path) &&
    path.split("/").every((p) => p !== "" && p !== "." && p !== "..")
  );
}
