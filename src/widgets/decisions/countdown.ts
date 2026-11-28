// The Decisions widget's view of auto mode's countdowns (T-M7-04): the decision auto store as `AutoCountdown`.
import { detailKey } from "../../state/decisions";
import { secondsLeft, type DecisionAutoStore } from "../../state/decisionAuto";
import type { AutoCountdown } from "./DecisionsWidget";

/** Seconds left per decision (as of the store's last tick), and the user stepping in (opening it). */
export function countdownOf(auto: DecisionAutoStore): AutoCountdown {
  return {
    subscribe: (listener) => auto.subscribe(listener),
    secondsLeft: (projectId, decisionId) => {
      const s = auto.getState();
      return secondsLeft(s.states[detailKey(projectId, decisionId)], s.at);
    },
    pause: (projectId, decisionId) => auto.getState().pause(projectId, decisionId),
  };
}
