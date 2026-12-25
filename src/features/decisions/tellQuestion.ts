// The focus of a decision that opens goes to its first open question. Pressed in something that goes away with it (Quick
// open, the decision before), a screen reader says the option there without the question: it is then told.
import { detailKey } from "../../state/decisions";

let asked: string | null = null;

export const askQuestion = (projectId: string, decisionId: string): void => {
  asked = detailKey(projectId, decisionId);
};

/** Once, for the decision that shows. */
export function questionAsked(projectId: string, decisionId: string): boolean {
  if (asked !== detailKey(projectId, decisionId)) return false;
  asked = null;
  return true;
}
