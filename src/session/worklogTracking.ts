import type { AiwsStatus, WorklogInfo } from "../ipc/types";
import { toIpcError } from "../ipc/errors";
import type { ProjectSession } from "./projectSession";

interface WorklogTrackingDeps {
  ensure(projectId: string): Promise<WorklogInfo | null>;
  notify(text: string): void;
  name: string;
  changed(): void;
}

/** A lock released by another project lets this one write again. */
const keyOf = (status: AiwsStatus): string =>
  JSON.stringify([
    status.path,
    status.state,
    status.owner?.kind ?? null,
    status.heldBy?.projectRoot ?? (status.heldBy ? "?" : null),
  ]);

export function trackWorklog(s: ProjectSession, deps: WorklogTrackingDeps): void {
  let runs = 0;
  /** There is none yet: the set-up makes it, which the status does not tell. */
  let none = false;
  const ensure = () => {
    const run = ++runs;
    deps.ensure(s.id).then(
      (info) => {
        if (s.disposed || run !== runs) return;
        s.worklog = info ?? undefined;
        none = info === null;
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
      if (next === key) {
        if (none && status.state === "ok" && status.owner?.kind !== "other" && !status.heldBy)
          ensure();
        return;
      }
      key = next;
      if (first) return;
      ensure();
      deps.changed();
    }),
  );
}
