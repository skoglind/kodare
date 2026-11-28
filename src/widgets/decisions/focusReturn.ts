// Esc in a decision returns focus to the same row of the Decisions widget (AC-M7-09, T-M7-02): the widget registers
// how to focus a row of its project while it is mounted; the decision view (T-M7-03) calls `returnToWidget` on Esc
// and keeps the focus where it is when it answers false (the widget is collapsed, hidden or the row is gone).

type Focuser = (decisionId: string) => boolean;

const focusers = new Map<string, Set<Focuser>>();

/** The widget of `projectId` can focus its rows; the returned function ends that. */
export function registerRowFocus(projectId: string, focus: Focuser): () => void {
  let set = focusers.get(projectId);
  if (!set) {
    set = new Set();
    focusers.set(projectId, set);
  }
  const held = set;
  held.add(focus);
  return () => {
    held.delete(focus);
    if (held.size === 0 && focusers.get(projectId) === held) focusers.delete(projectId);
  };
}

/** Focuses decision `decisionId`'s row in the project's widget; false when no widget shows it. */
export function returnToWidget(projectId: string, decisionId: string): boolean {
  for (const focus of focusers.get(projectId) ?? []) if (focus(decisionId)) return true;
  return false;
}
