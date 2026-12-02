// The project repository's worktrees in the Files tab (T-UX-02): read on mount and again after the repository's state
// changed (the watcher's `.git` entries, including `.git/worktrees` for `git worktree add/remove`), at most once per
// DELAY_MS. An answer that says the same keeps the old object (no re-render); a failure keeps the last answer.
import { useEffect, useRef, useState } from "react";
import type { WorktreeList } from "../../ipc/types";
import { sameList } from "../../state/worktrees";
import type { WorktreeServices } from "./ExplorerHost";

/** Changes are collected this long before the list is read again. */
export const DELAY_MS = 300;

export function useWorktrees(
  services: WorktreeServices | undefined,
  projectId: string,
): WorktreeList | null {
  const [list, setList] = useState<WorktreeList | null>(null);
  const latest = useRef(0);
  useEffect(() => {
    if (!services) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let gone = false;
    const read = () => {
      const id = ++latest.current;
      services.list(projectId).then(
        (next) => {
          if (gone || id !== latest.current) return;
          setList((old) => (sameList(old, next) ? old : next));
        },
        () => {},
      );
    };
    read();
    const stop = services.changes(projectId, () => {
      if (timer === null)
        timer = setTimeout(() => {
          timer = null;
          read();
        }, DELAY_MS);
    });
    return () => {
      gone = true;
      if (timer !== null) clearTimeout(timer);
      stop();
      setList(null);
    };
  }, [services, projectId]);
  return list;
}
