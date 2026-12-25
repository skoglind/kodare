// The next open decision, also in another open project.
import type { StoreApi } from "zustand/vanilla";
import type { DecisionEntry } from "../../ipc/types";
import { summaryOf, type DecisionsState, type DecisionsStore } from "../../state/decisions";
import type { NoticeLevel } from "../../state/notices";
import type { WayBack } from "../../state/wayBack";
import { visible } from "../../text/visible";
import { waitingAfter } from "./render";
import { askQuestion } from "./tellQuestion";

interface Project {
  id: string;
  name: string;
}

export interface NextElsewhere {
  project: Project;
  entry: DecisionEntry;
  /** Open in that project. */
  left: number;
}

const waitingIn = (s: DecisionsState, projectId: string): DecisionEntry[] => {
  const summary = summaryOf(s, projectId);
  return summary && !summary.unavailable ? waitingAfter(summary.entries, null) : [];
};

/** The one after `shown`, round to the first; undefined when no other is open. */
function following(waiting: readonly DecisionEntry[], shown: string | null) {
  const next = waiting[(waiting.findIndex((e) => e.id === shown) + 1) % waiting.length];
  return next?.id === shown ? undefined : next;
}

/** Blocking first, then oldest, over all the projects but `except`. */
export function nextElsewhere(
  s: DecisionsState,
  projects: readonly Project[],
  except: string,
): NextElsewhere | null {
  const of = new Map<DecisionEntry, { project: Project; left: number }>();
  for (const project of projects) {
    if (project.id === except) continue;
    const waiting = waitingIn(s, project.id);
    for (const entry of waiting) of.set(entry, { project, left: waiting.length });
  }
  const entry = waitingAfter([...of.keys()], null)[0];
  return entry ? { entry, ...of.get(entry)! } : null;
}

/** What a decision's view needs to lead to other projects. */
export interface Elsewhere {
  projects(): readonly Project[];
  open(projectId: string, decisionId: string): void;
  back?: WayBack;
}

interface NextDecisionServices {
  decisions: DecisionsStore;
  projects: StoreApi<{
    projects: readonly Project[];
  }>;
  wayBack: WayBack;
  /** The decision that the project's Documents show. */
  shown(projectId: string): string | null;
  /** Makes the project the active one and opens the decision. */
  show(projectId: string, decisionId: string): void;
  notify(text: string, level?: NoticeLevel): void;
}

export function createNextDecision(services: NextDecisionServices) {
  const { decisions, projects, wayBack } = services;
  const projectOf = (id: string) => projects.getState().projects.find((p) => p.id === id);
  const open = (projectId: string, decisionId: string) =>
    wayBack.lead(() => services.show(projectId, decisionId), true);
  const elsewhere: Elsewhere = {
    projects: () => projects.getState().projects,
    open,
    back: wayBack,
  };

  return {
    open,
    elsewhere,
    /** The project's own first, from the one shown to the one after it. */
    next(projectId: string) {
      const waiting = waitingIn(decisions.getState(), projectId);
      const own = following(waiting, services.shown(projectId));
      if (own) {
        askQuestion(projectId, own.id);
        return open(projectId, own.id);
      }
      const other = nextElsewhere(decisions.getState(), projects.getState().projects, projectId);
      if (!other)
        return services.notify(
          waiting.length ? "No other open decision" : "No open decisions",
          "info",
        );
      askQuestion(other.project.id, other.entry.id);
      open(other.project.id, other.entry.id);
      const here = visible(projectOf(projectId)?.name ?? "this project");
      services.notify(
        `No ${waiting.length ? "other open decision" : "open decision left"} in ${here}. The next one is in ${visible(other.project.name)}.`,
        "info",
      );
    },
  };
}
