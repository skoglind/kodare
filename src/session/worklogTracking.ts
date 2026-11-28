// The project's worklog as its consumers see it (T-M4-15, T-M5-06): ensured when the project opens, and again each
// time its AI workspace changes — a settings reload, Create, Initialize, Take ownership, a lock another project
// released: anything that answers `aiwsStatus` anew. The
// session's `worklog` (with its root: the project's, or the AI workspace's outside it) is what the close step polls and
// names in its save line; a refusal (another project holds the AI workspace, H9) is a notice and no worklog.
import type { AiwsStatus, WorklogInfo } from "../ipc/types";
import { toIpcError } from "../ipc/errors";
import type { ProjectSession } from "./projectSession";

export interface WorklogTrackingDeps {
  /** `worklog_ensure`: the worklog's files where missing; null without an AI workspace to keep it in. */
  ensure(projectId: string): Promise<WorklogInfo | null>;
  notify(text: string): void;
  /** The project's name, for the notice. */
  name: string;
  /** The AI workspace changed (after the first answer): widgets and the watch set follow it. */
  changed(): void;
}

/** What makes another AI workspace for the consumers: its path, its state, whose it is, and who else holds its lock
 * (a lock released by another project lets this one write again, T-M5-08). */
const keyOf = (status: AiwsStatus): string =>
  JSON.stringify([
    status.path,
    status.state,
    status.owner?.kind ?? null,
    status.heldBy?.projectRoot ?? (status.heldBy ? "?" : null),
  ]);

export function trackWorklog(s: ProjectSession, deps: WorklogTrackingDeps): void {
  let runs = 0;
  const ensure = () => {
    const run = ++runs;
    deps.ensure(s.id).then(
      (info) => {
        if (!s.disposed && run === runs) s.worklog = info ?? undefined;
      },
      (e: unknown) => {
        if (s.disposed || run !== runs) return;
        s.worklog = undefined;
        deps.notify(`No worklog for ${deps.name}: ${toIpcError(e).message}`);
      },
    );
  };
  ensure();
  // The first answer only sets the baseline: the worklog was just ensured.
  let key: string | null = null;
  s.onDispose(
    s.aiwsStatus.add((status) => {
      const next = keyOf(status);
      const first = key === null;
      if (next === key) return;
      key = next;
      if (first) return;
      ensure();
      deps.changed();
    }),
  );
}
