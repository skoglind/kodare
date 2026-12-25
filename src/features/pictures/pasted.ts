// The picture that was just pasted: its comment field has the cursor when it opens.
let waiting: string | null = null;

const keyOf = (projectId: string, path: string) => `${projectId}\n${path}`;

export function expectComment(projectId: string, path: string): void {
  waiting = keyOf(projectId, path);
}

/** Once. */
export function takeExpected(projectId: string, path: string): boolean {
  if (waiting !== keyOf(projectId, path)) return false;
  waiting = null;
  return true;
}
