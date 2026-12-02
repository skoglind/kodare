// Decision fixtures for the decision view and history tests (T-M7-03): the protocol's worked example (§9, DEC-000012)
// and variations — pending, blocking, answered, corrected, auto-answered, withdrawn, superseded, invalid, incomplete.
import { vi } from "vitest";
import type {
  AnswerVersion,
  DecisionDetail,
  DecisionEntry,
  DecisionFile,
  DecisionsSummary,
  DecisionsUpdate,
} from "../ipc/types";
import { createDecisionsStore, type DecisionsStore } from "../state/decisions";
import { IpcError } from "../ipc/types";

export const decisionFile = (extra: Partial<DecisionFile> = {}): DecisionFile => ({
  schema_version: 1,
  id: "DEC-000012",
  created_at: "2026-11-28T14:05:00+01:00",
  title: "Storage format for exported reports",
  category: "data_model",
  priority: "blocking",
  blocking: ["T-42", "T-43"],
  context: {
    description:
      "Reports are exported from the **report view**.\n\n```rust\npub fn export(report: &Report) -> Result<Vec<u8>, ExportError>\n```\n",
    why_human_input: "The format is visible to users and hard to change once files exist.",
    impact: "Decides the exporter (T-42) and the import tool (T-43).",
    task_id: "T-41",
    alternatives: "Keep plain text (no tooling, but nothing can read it back).",
    files: [
      { path: "src/report/export.rs", line: 12, note: "the current exporter" },
      { path: "docs/reports.md" },
    ],
  },
  questions: [
    {
      id: "format",
      header: "Format",
      prompt: "Which file format should exported reports use?",
      type: "single",
      required: true,
      allow_other: true,
      options: [
        {
          id: "json",
          label: "JSON",
          description: "Easy to read back; larger files.",
          preview: {
            kind: "code",
            language: "json",
            content: '{ "title": "Q3", "rows": [ { "name": "a", "value": 1 } ] }\n',
          },
        },
        {
          id: "csv",
          label: "CSV",
          description: "Opens in spreadsheets; no nested data.",
          preview: { kind: "markdown", content: "| name | value |\n|---|---|\n| a | 1 |\n" },
        },
      ],
    },
    {
      id: "targets",
      header: "Targets",
      prompt: "Where may reports be exported to?",
      type: "multiple",
      required: true,
      allow_other: false,
      min_select: 1,
      max_select: 2,
      options: [
        { id: "disk", label: "Local disk" },
        { id: "clipboard", label: "Clipboard" },
        { id: "email", label: "E-mail draft" },
      ],
    },
    {
      id: "compress",
      header: "Compress",
      prompt: "Compress exports larger than 1 MiB?",
      type: "yes_no",
      required: false,
      allow_other: false,
      options: [],
    },
    {
      id: "naming",
      header: "File name",
      prompt: "How should exported files be named?",
      type: "text",
      required: true,
      multiline: false,
      max_length: 200,
      placeholder: "report-{date}.json",
    },
  ],
  recommendation: [
    {
      question_id: "format",
      option_ids: ["json"],
      rationale: "Round-trips without loss, and the import tool (T-43) gets it for free.",
    },
    {
      question_id: "targets",
      option_ids: ["disk"],
      rationale: "The only target every platform supports today.",
    },
  ],
  supersedes: [],
  related: ["DEC-000009"],
  requires_human: false,
  ...extra,
});

export const version = (
  n: number,
  state: AnswerVersion["state"],
  extra: Partial<AnswerVersion> = {},
  answer: Partial<NonNullable<AnswerVersion["answer"]>> = {},
): AnswerVersion => ({
  version: n,
  file: n === 1 ? "DEC-000012.answer.yaml" : `DEC-000012.answer.${n}.yaml`,
  sha256: `sha-v${n}`,
  state,
  answeredBy: "user",
  answeredAt: n === 1 ? "2026-11-28T15:20:41+01:00" : "2026-11-29T09:02:10+01:00",
  problems: [],
  reasons: [],
  answer:
    state === "invalid"
      ? null
      : {
          schema_version: 1,
          decision_id: "DEC-000012",
          decision_sha256: "sha-dec",
          answered_at: n === 1 ? "2026-11-28T15:20:41+01:00" : "2026-11-29T09:02:10+01:00",
          answer_version: n,
          answered_by: "user",
          answers:
            n === 1
              ? [
                  { question_id: "format", option_ids: ["csv"] },
                  {
                    question_id: "targets",
                    option_ids: ["disk", "clipboard"],
                    comment: "Clipboard only for small reports.",
                  },
                  { question_id: "naming", text: "report-{title}-{date}" },
                ]
              : [
                  { question_id: "format", option_ids: ["json"] },
                  {
                    question_id: "targets",
                    option_ids: ["disk", "clipboard"],
                    comment: "Clipboard only for small reports.",
                  },
                  { question_id: "compress", option_ids: ["yes"] },
                  { question_id: "naming", text: "report-{title}-{date}" },
                ],
          ...(n > 1 ? { note: "CSV cannot hold the nested totals; I had missed that." } : {}),
          ...answer,
        },
  ...extra,
});

export const detailOf = (extra: Partial<DecisionDetail> = {}): DecisionDetail => {
  const decision = extra.decision === undefined ? decisionFile() : extra.decision;
  return {
    revision: 1,
    id: "DEC-000012",
    status: "pending",
    was: null,
    file: "DEC-000012.decision.yaml",
    sha256: "sha-dec",
    title: decision?.title ?? null,
    category: decision?.category ?? null,
    priority: decision?.priority ?? null,
    createdAt: decision?.created_at ?? null,
    requiresHuman: false,
    blockedTasks: decision?.blocking ?? [],
    unansweredRequired: 3,
    activeVersion: null,
    answers: [],
    proposal: null,
    closure: null,
    used: null,
    archived: false,
    supersededBy: [],
    supersedes: [],
    related: decision?.related ?? [],
    referencedBy: [],
    reasons: [],
    warnings: [],
    editedAfterSeen: false,
    firstSeen: "2026-11-28T14:06:00+01:00",
    lastEventAt: null,
    decision,
    provenance: [],
    missingFiles: [],
    recordedAnswersLost: [],
    files: [
      {
        name: "DEC-000012.decision.yaml",
        decisionId: "DEC-000012",
        kind: "decision",
        version: null,
        status: "valid",
        sha256: "sha-dec",
        problems: [],
        reasons: [],
        detail: null,
      },
    ],
    ...extra,
  };
};

/** The summary entry matching a detail. */
export const entryOf = (d: DecisionDetail, extra: Partial<DecisionEntry> = {}): DecisionEntry => ({
  id: d.id,
  status: d.status,
  was: d.was,
  sha256: d.sha256,
  title: d.title,
  category: d.category,
  priority: d.priority,
  createdAt: d.createdAt,
  requiresHuman: d.requiresHuman,
  blockedTasks: d.blockedTasks,
  unansweredRequired: d.unansweredRequired,
  activeVersion: d.activeVersion,
  versions: d.answers.length,
  answeredBy: d.answers.find((a) => a.state === "active")?.answeredBy ?? null,
  provenance: d.provenance.find((p) => p.version === d.activeVersion)?.provenance ?? null,
  proposal: d.proposal?.state ?? null,
  editedAfterSeen: d.editedAfterSeen,
  firstSeen: d.firstSeen,
  lastEventAt: d.lastEventAt,
  reasons: d.reasons.map((r) => r.code),
  warnings: d.warnings.length,
  recordedAnswersLost: d.recordedAnswersLost.length,
  used: d.used?.current ?? false,
  archived: d.archived,
  ...extra,
});

export const summaryOf = (
  entries: DecisionEntry[],
  unavailable: DecisionsSummary["unavailable"] = null,
  revision = 1,
): DecisionsSummary => ({
  revision,
  unavailable,
  counts: {
    pending: entries.filter((e) => e.status === "pending").length,
    blocking: entries.filter((e) => e.status === "pending" && e.priority === "blocking").length,
    answered: entries.filter((e) => e.status === "answered").length,
    superseded: entries.filter((e) => e.status === "superseded").length,
    withdrawn: entries.filter((e) => e.status === "withdrawn").length,
    invalid: entries.filter((e) => e.status === "invalid").length,
    incomplete: 0,
    archived: 0,
  },
  entries,
});

/** A store over fixed details: `entries` (default: one per detail) as the summary of project "p1". */
export function storeWith(
  details: DecisionDetail[],
  entries: DecisionEntry[] = details.map((d) => entryOf(d)),
  unavailable: DecisionsSummary["unavailable"] = null,
  /** Archived decisions (T-INV-50): counted in the summary, listed by `archived`, shown by `show`. */
  archived: DecisionDetail[] = [],
): { store: DecisionsStore; show: ReturnType<typeof vi.fn> } {
  const show = vi.fn(async (_p: string, id: string) => {
    const d = details.find((x) => x.id === id) ?? archived.find((x) => x.id === id);
    if (!d) throw new IpcError("NotFound", `${id} does not exist`);
    return d;
  });
  const withArchived = (s: DecisionsSummary): DecisionsSummary => ({
    ...s,
    counts: { ...s.counts, archived: archived.length },
  });
  const store = createDecisionsStore({
    listen: async (_cb: (u: DecisionsUpdate) => void) => undefined,
    list: async () => withArchived(summaryOf(entries, unavailable)),
    show,
    archived: async () => withArchived(summaryOf(archived.map((d) => entryOf(d)))),
  });
  store.getState().track("p1");
  return { store, show };
}
