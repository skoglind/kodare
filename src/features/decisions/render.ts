// Every string from a decision file is untrusted: callers show it as text (`visible`) or through
// the inert Markdown renderer (DecisionMarkdown.tsx), never as HTML.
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
} from "../../ipc/types";
import { visible } from "../../text/visible";
import { hasPlainParts } from "../../state/paths";

export { visible };

export function statusText(status: DecisionStatus, agent: string): string {
  switch (status) {
    case "pending":
      return "Open";
    case "answered":
      return "Answered";
    case "superseded":
      return "Superseded";
    case "withdrawn":
      return `Withdrawn by ${agent}`;
    case "invalid":
      return "Invalid file";
  }
}

/** "Withdrawn by Claude Code · was answered" */
export function fullStatusText(
  status: DecisionStatus,
  was: "pending" | "answered" | null,
  agent: string,
): string {
  const base = statusText(status, agent);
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

/** `countdown`: an auto answer's seconds. */
export function provenanceText(
  provenance: Provenance | null,
  answeredBy: AnswerVersion["answeredBy"],
  agent: string,
  countdown?: number,
): { label: string; explain: string | null; kind: "kodare" | "auto" | "chat" | "external" } {
  if (provenance === "kodare") {
    if (answeredBy === "claude_auto")
      return {
        label: `Answered automatically by ${agent}`,
        explain: countdown !== undefined ? `after a ${countdown} s countdown` : null,
        kind: "auto",
      };
    return { label: "Answered in Kodare", explain: null, kind: "kodare" };
  }
  if (provenance === "chat") return { label: "Answered in the chat", explain: null, kind: "chat" };
  return {
    label: "Not answered in this Kodare",
    explain: "on another computer, by hand or by an agent",
    kind: "external",
  };
}

/** "Choose 1–2"; null where the marks and the field say it. */
export function questionHint(q: DecisionQuestion): string | null {
  if (q.type !== "multiple") return null;
  if (q.min_select === q.max_select) return `Choose ${q.min_select}`;
  if (q.max_select >= q.options.length && q.min_select <= 1)
    return q.min_select === 0 ? "Choose any" : "Choose one or more";
  return `Choose ${q.min_select}–${q.max_select}`;
}

const LINE = 75;
const SHORT = 10;
/** Whether the background is read faster than it is opened; `rows`: its files and links. */
export function isShort(texts: readonly string[], rows: number): boolean {
  const lines = texts
    .flatMap((t) => t.trim().split("\n"))
    .reduce((n, line) => n + Math.max(1, Math.ceil(line.length / LINE)), rows);
  return lines <= SHORT;
}

/** A `yes_no` without options gets Yes / No. */
export function optionsOf(q: DecisionQuestion) {
  if (q.type === "text") return [];
  if (q.type === "yes_no" && q.options.length === 0)
    return [
      { id: "yes", label: "Yes" },
      { id: "no", label: "No" },
    ];
  return q.options;
}

export const recommendationFor = (d: DecisionFile, questionId: string) =>
  d.recommendation.find((r) => r.question_id === questionId) ?? null;

export const answerFor = (
  a: AnswerVersion | null,
  questionId: string,
): DecisionQuestionAnswer | null =>
  a?.answer?.answers.find((x) => x.question_id === questionId) ?? null;

export const activeVersion = (d: DecisionDetail): AnswerVersion | null =>
  d.answers.find((a) => a.state === "active") ?? null;

/** The active one first, then the rest newest first. */
export function versionsInOrder(d: DecisionDetail): AnswerVersion[] {
  return [...d.answers].sort((a, b) => {
    if (a.state === "active") return -1;
    if (b.state === "active") return 1;
    return b.version - a.version;
  });
}

/** `detail.provenance` is in the order of `detail.answers`. */
export function provenanceOf(d: DecisionDetail, a: AnswerVersion): Provenance | null {
  return d.provenance.find((p) => p.version === a.version)?.provenance ?? null;
}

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

export type HistoryFilter = "open" | "answered" | "all";
/**
 * "waiting": the open decisions first, blocking ones first, oldest first; then the rest newest
 * first.
 */
export type HistorySort = "waiting" | "newest" | "oldest";

export function inFilter(e: DecisionEntry, f: HistoryFilter): boolean {
  if (f === "all") return true;
  if (f === "open") return e.status === "pending";
  return e.status === "answered";
}

/** The last event (an answer, a closure), else the creation. */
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

/**
 * Blocking first, then oldest; `except` is the one just answered, which the summary may still list
 * as pending.
 */
export function waitingAfter(entries: DecisionEntry[], except: string | null): DecisionEntry[] {
  return sortEntries(
    entries.filter((e) => e.status === "pending" && e.id !== except),
    "waiting",
  );
}

/** The words an entry is found by without its full text. */
export function entryText(e: DecisionEntry, agent: string): string {
  return [
    e.id,
    e.title ?? "",
    statusText(e.status, agent),
    e.category ? CATEGORY_TEXT[e.category] : "",
    ...e.blockedTasks,
  ].join("\n");
}

/** For History's search: every text of the decision, its answer versions and closure. */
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
    out.push(a.answer?.note ?? "", a.answer?.x_said_in_chat ?? "");
    for (const x of a.answer?.answers ?? []) {
      out.push(x.text ?? "", x.other_text ?? "", x.comment ?? "");
      const q = f?.questions.find((q) => q.id === x.question_id);
      for (const id of x.option_ids ?? [])
        out.push(q ? (optionsOf(q).find((o) => o.id === id)?.label ?? id) : id);
    }
  }
  out.push(d.closure?.closure?.reason ?? "");
  return out.join("\n");
}

/** Every word of `query`, case-insensitive. */
export function matches(text: string, query: string): boolean {
  const hay = text.toLocaleLowerCase();
  return query
    .toLocaleLowerCase()
    .split(/\s+/)
    .filter(Boolean)
    .every((w) => hay.includes(w));
}

/**
 * Whether a `context.files` path may be opened: relative, `/`-separated, no empty, `.` or `..`
 * component. The backend's path guard checks it again.
 */
export function projectPath(path: string): boolean {
  return (
    path !== "" &&
    !path.startsWith("/") &&
    !path.includes("\\") &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(path) &&
    hasPlainParts(path)
  );
}
