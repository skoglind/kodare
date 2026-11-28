// Auto-mode fixtures (T-M7-04): a decision with Claude's open proposal, and an auto store over it with doubles.
import { vi } from "vitest";
import type {
  DecisionAnswerOutcome,
  DecisionAutoLevel,
  DecisionDetail,
  DecisionPausedProposal,
} from "../ipc/types";
import { createDecisionAuto } from "../state/decisionAuto";
import { decisionFile, detailOf, storeWith } from "./decisionFixtures";

export const SHA = "p".repeat(64);

export function withProposal(extra: Partial<DecisionDetail> = {}): DecisionDetail {
  const decision = decisionFile({ priority: "normal", blocking: [] });
  return detailOf({
    decision,
    priority: "normal",
    blockedTasks: [],
    proposal: {
      file: "DEC-000012.proposed.yaml",
      sha256: SHA,
      state: "open",
      problems: [],
      reasons: [],
      proposal: {
        schema_version: 1,
        decision_id: "DEC-000012",
        decision_sha256: "sha-dec",
        proposed_at: "2026-11-28T15:00:00Z",
        answers: [
          { question_id: "format", option_ids: ["json"] },
          { question_id: "targets", option_ids: ["disk"] },
          { question_id: "naming", text: "auto-{date}" },
        ],
        rationale: "JSON round-trips.",
      },
    },
    ...extra,
  });
}

export const ANSWERED: DecisionAnswerOutcome = {
  kind: "answered",
  decisionId: "DEC-000012",
  answerFile: "DEC-000012.answer.yaml",
  answerVersion: 1,
  answerSha256: "a".repeat(64),
};

export function autoSetup(
  detail: DecisionDetail = withProposal(),
  {
    level = "normal",
    seconds = 10,
    paused = [],
    commit = async () => ANSWERED,
  }: {
    level?: DecisionAutoLevel;
    seconds?: number;
    paused?: DecisionPausedProposal[];
    commit?: () => Promise<DecisionAnswerOutcome>;
  } = {},
) {
  const { store } = storeWith([detail]);
  const services = {
    status: vi.fn(async () => ({ level, countdownSeconds: seconds })),
    set: vi.fn(async (_p: string, l: DecisionAutoLevel, s: number) => ({
      level: l,
      countdownSeconds: s,
    })),
    commit: vi.fn(commit),
    pause: vi.fn(async () => undefined),
    paused: vi.fn(async () => paused),
  };
  const auto = createDecisionAuto(store, services);
  return { store, auto, services };
}
