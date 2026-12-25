// A change list of `src-tauri/templates/`: its last entry is the current version.

export function versionsOf(
  list: readonly { version: number; rewritten?: unknown; changes?: unknown }[],
): { current: number; text: number } {
  const changed = [...list].reverse().find((c) => c.rewritten ?? c.changes);
  return {
    current: list.at(-1)!.version,
    /** The last version that changed the text itself. */
    text: changed?.version ?? 1,
  };
}
