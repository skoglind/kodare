// Everything that waits for the user, over all open projects: the statusbar counts it and lists it.
import type { DecisionEntry, TaskEntry } from "../ipc/types";
import { agentOf } from "./agents";
import { markerOf, type ClaudeWaitingState } from "./claudeWaiting";

const KINDS = ["question", "interrupted", "decision", "review", "finished", "ended"] as const;
export type WaitKind = (typeof KINDS)[number];

export interface Wait {
  kind: WaitKind;
  project: { id: string; name: string };
  /** The decision or the task. */
  item: { id: string; title: string | null } | null;
  /** ms since the epoch */
  since: number | null;
  /** Work stands still until the user has seen to it. */
  stops: boolean;
}

interface WaitSources {
  claude: Pick<ClaudeWaitingState, "byProject" | "interrupted">;
  decisions(projectId: string): readonly DecisionEntry[];
  tasks(projectId: string): readonly TaskEntry[];
}

const time = (text: string | null): number | null => {
  const t = Date.parse(text ?? "");
  return Number.isNaN(t) ? null : t;
};

function ofClaude(claude: WaitSources["claude"], projectId: string): Partial<Wait> | null {
  const since = claude.interrupted[projectId];
  if (since !== undefined) return { kind: "interrupted", since, stops: true };
  const mark = markerOf(claude, projectId);
  if (mark?.kind === "asking") return { kind: "question", since: mark.since, stops: true };
  // That it is done is news until it is seen.
  if (!mark || mark.seen) return null;
  return { kind: mark.kind === "ended" ? "ended" : "finished", since: mark.since };
}

/** What stops work first, but a blocking decision after Claude Code itself; of the same rank the oldest first. */
const rank = (w: Wait): number =>
  w.kind === "decision" && !w.stops ? KINDS.indexOf("review") + 0.5 : KINDS.indexOf(w.kind);

export function allWaits(
  projects: readonly { id: string; name: string }[],
  { claude, decisions, tasks }: WaitSources,
): Wait[] {
  const waits = projects.flatMap(({ id, name }): Wait[] => {
    const none = { project: { id, name }, item: null, since: null, stops: false };
    const own = ofClaude(claude, id);
    return [
      ...(own ? [{ ...none, kind: "question" as const, ...own }] : []),
      ...decisions(id)
        .filter((d) => d.status === "pending")
        .map((d) => ({
          ...none,
          kind: "decision" as const,
          item: { id: d.id, title: d.title },
          since: time(d.createdAt),
          stops: d.priority === "blocking",
        })),
      ...tasks(id)
        .filter((t) => t.status === "in_review")
        .map((t) => ({
          ...none,
          kind: "review" as const,
          item: { id: t.id, title: t.title },
          since: time(t.updatedAt),
        })),
    ];
  });
  return waits.sort((a, b) => rank(a) - rank(b) || (a.since ?? 0) - (b.since ?? 0));
}

const COUNTED: Record<WaitKind, (n: number) => string> = {
  question: (n) => `${n} question${n === 1 ? "" : "s"}`,
  interrupted: (n) => `${n} stopped`,
  decision: (n) => `${n} decision${n === 1 ? "" : "s"}`,
  review: (n) => `${n} to review`,
  finished: (n) => `${n} finished`,
  ended: (n) => `${n} ended`,
};

/** "2 questions · 3 decisions · 1 to review"; empty when nothing waits. */
export const waitsText = (waits: readonly Wait[]): string =>
  KINDS.map((kind) => [kind, waits.filter((w) => w.kind === kind).length] as const)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => COUNTED[kind](n))
    .join(" · ");

/** After the agent's name. */
const AGENT_TEXT: Record<Exclude<WaitKind, "decision" | "review">, string> = {
  question: "is asking you",
  interrupted: "was stopped and can go on",
  finished: "is waiting for you",
  ended: "has ended",
};

export const waitTitle = (w: Wait): string =>
  w.kind === "decision" || w.kind === "review"
    ? (w.item?.title ?? w.item?.id ?? "")
    : `${agentOf(w.project.id).name} ${AGENT_TEXT[w.kind]}`;

/** What Claude Code in other projects than the one shown has come to: spoken when it changes. */
export const spokenWaits = (waits: readonly Wait[], activeId: string | null): string =>
  waits
    .filter((w) => w.item === null && w.project.id !== activeId)
    .map((w) => `${waitTitle(w)} in ${w.project.name}`)
    .join(". ");
