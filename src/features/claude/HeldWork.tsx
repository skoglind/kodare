// The work the usage rules hold back in any open project, for the statusbar's usage box.
import { useMemo } from "react";
import { useStore } from "zustand";
import type { UsageControlView } from "../../ipc/types";
import { commonName } from "../../state/agents";
import { visible } from "../../text/visible";
import { useNow } from "../../ui/common/age";
import type { HeldField } from "../../ui/StatusBar";
import { useAction } from "../../ui/useAction";
import { HeldButtons, heldText, type UsageControlActions } from "./UsageControlBlock";
import { ErrorLine } from "../../ui/common/loadStates";

type Projects = readonly { id: string; name: string }[];

/** Undefined: nothing is held. */
export function useHeldWork(
  control: UsageControlActions,
  projects: Projects,
): HeldField | undefined {
  // As text: the store changes every few seconds, what it says here does not.
  const held = useStore(control.store, ({ byProject }) =>
    JSON.stringify(
      projects.flatMap(({ id, name }) => {
        const h = byProject[id]?.held;
        return h ? [{ id, name, asks: h.due && h.action === "ask", action: h.action }] : [];
      }),
    ),
  );
  return useMemo(() => {
    const list = JSON.parse(held) as { id: string; name: string; asks: boolean }[];
    if (list.length === 0) return undefined;
    return {
      asks: list.filter((p) => p.asks).map((p) => visible(p.name)),
      content: held,
      agent: commonName(
        list.filter((p) => p.asks).map((p) => p.id),
        "The agent",
      ),
      box: <HeldWork control={control} projects={list} />,
    };
  }, [held, control]);
}

function HeldWork({ control, projects }: { control: UsageControlActions; projects: Projects }) {
  const byProject = useStore(control.store, (s) => s.byProject);
  const now = useNow(true);
  return projects.map(({ id, name }) => {
    const view = byProject[id];
    return (
      view?.held && (
        <HeldProject key={id} id={id} name={name} view={view} control={control} now={now} />
      )
    );
  });
}

function HeldProject({
  id,
  name,
  view,
  control,
  now,
}: {
  id: string;
  name: string;
  view: UsageControlView;
  control: UsageControlActions;
  now: number;
}) {
  const { busy, error, run } = useAction();
  return (
    <div className="usage__in-force" role="group" aria-label={visible(name)}>
      <p>
        <strong>{visible(name)}</strong> {heldText(view, now)}
      </p>
      <div className="usage__row">
        <HeldButtons projectId={id} view={view} control={control} busy={busy} run={run} />
      </div>
      {error && <ErrorLine className="widget__note">{error}</ErrorLine>}
    </div>
  );
}
