// Esc in a task returns focus to the row it was opened from (as for decisions, AC-M7-09): the Tasks widget and the
// Tasks tab register how to focus a row of their project while their body is mounted; the task document (T-TASK-e)
// calls `returnToTaskRow` on Esc and keeps the focus where it is when it answers false (nothing shows the row).

type Focuser = (taskId: string) => boolean;

const focusers = new Map<string, Set<Focuser>>();

/** A list of `projectId` can focus its rows; the returned function ends that. */
export function registerTaskRowFocus(projectId: string, focus: Focuser): () => void {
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

/** Focuses task `taskId`'s row where one is shown; false when none is. */
export function returnToTaskRow(projectId: string, taskId: string): boolean {
  for (const focus of focusers.get(projectId) ?? []) if (focus(taskId)) return true;
  return false;
}
