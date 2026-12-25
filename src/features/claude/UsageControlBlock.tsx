import type { MouseEvent } from "react";
import { useStore } from "zustand";
import type { UsageControlView, UsageQuota } from "../../ipc/types";
import { goesOnByItself, runsText, type UsageControl } from "./usageControl";
import { Button } from "../../ui/common/Button";
import { useAction } from "../../ui/useAction";
import { whenText } from "../../text/when";
import { ErrorLine } from "../../ui/common/loadStates";

export type UsageControlActions = Pick<UsageControl, "store" | "ignore" | "cancel" | "resume">;

const QUOTA: Record<UsageQuota, string> = { fiveHour: "5 h", sevenDay: "7 d" };
const RESOURCE = { memory: "Memory", processor: "Processor" };

/** The lower of the usage level's and the user's own; null: no maximum. */
function maxAgentsNow(v: UsageControlView): number | null {
  const all = [v.inForce.maxAgents, v.ownMax].filter((n): n is number => n !== null);
  return all.length === 0 ? null : Math.min(...all);
}

/** The stricter action of each pair says the milder one's part. */
function inForceText(v: UsageControlView): string {
  const f = v.inForce;
  const max = maxAgentsNow(v);
  const computer = v.computer?.ignored === false ? v.computer : null;
  const parts = [
    f.agentsFinish || computer?.stops
      ? "agents finish"
      : f.noNewAgents || computer
        ? "no new agents"
        : max !== null
          ? `max ${max} ${max === 1 ? "agent" : "agents"}`
          : null,
    f.mainStops || computer?.stops ? "main stops" : f.noNewTask ? "no new task" : null,
  ].filter((p): p is string => p !== null);
  const text = parts.join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

const switchText = ({ kind, to }: NonNullable<UsageControlView["switch"]>) =>
  `Main switches to ${to === "default" || to === "auto" ? `your own ${kind}` : to} when idle`;

/** Null: nothing is held. */
export function heldText({ held, computer }: UsageControlView, now: number): string | null {
  if (!held) return null;
  if (held.due) return held.action === "resume" ? "Waits for an empty prompt" : "Usage is back";
  if (held.computer || (computer?.stops && held.until !== null && held.until <= now))
    return `Waits for ${computer?.resource ?? "the computer"}`;
  if (held.until === null) return "Stopped, reset time unknown";
  const at = whenText(held.until, new Date(now));
  if (held.action === "resume") return `Stopped, continues ${at}`;
  return held.action === "ask" ? `Stopped, asks ${at}` : "Stopped, waits for you";
}

/** Null: nothing is held, or it waits for the user. */
export const stoppedText = (view: UsageControlView | undefined, now = Date.now()): string | null =>
  view && goesOnByItself(view) ? heldText(view, now) : null;

/** What the user can answer about held work. */
export function HeldButtons({
  projectId,
  view: { held },
  control,
  busy,
  run,
}: {
  projectId: string;
  view: UsageControlView;
  control: UsageControlActions;
  busy: boolean;
  run: ReturnType<typeof useAction>["run"];
}) {
  // The pressed button goes with the answer: a box it was in keeps the keyboard.
  const answer = (act: (id: string) => Promise<void>) => (e: MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.closest<HTMLElement>("[role='dialog']");
    run(
      () => act(projectId),
      () => setTimeout(() => document.activeElement === document.body && box?.focus(), 0),
    );
  };
  return (
    <>
      {held?.due && (
        <Button busy={busy} onClick={answer(control.resume)}>
          Continue
        </Button>
      )}
      {held && held.action !== "nothing" && held.until !== null && (
        <Button busy={busy} onClick={answer(control.cancel)}>
          Stay stopped
        </Button>
      )}
    </>
  );
}

export function UsageControlBlock({
  projectId,
  control,
  now,
}: {
  projectId: string;
  control: UsageControlActions;
  now: number;
}) {
  const view = useStore(control.store, (s) => s.byProject[projectId]);
  const { busy, error, run } = useAction();
  if (!view) return null;
  const { held, computer } = view;
  const ignoreUntil = view.mode === "off" ? null : view.ignoreUntil;
  const because = [
    ...(view.mode === "off" ? [] : view.inForce.because.map((q) => QUOTA[q])),
    ...(computer?.ignored === false ? [RESOURCE[computer.resource]] : []),
  ];
  const limited = because.length > 0;
  const stops = view.inForce.mainStops || computer?.stops === true;
  // What the main session does not run with, yet or at all, has a line of its own.
  const main = { ...view.inForce.main };
  for (const kind of view.kept) main[kind] = null;
  if (view.switch) main[view.switch.kind] = null;
  const runs = runsText({ main, agents: view.inForce.agents });
  const said = runs.length > 0 || view.kept.length > 0 || view.switch;
  if (!limited && !held && ignoreUntil === null && !computer && !said) return null;
  const at = (ms: number) => whenText(ms, new Date(now));
  return (
    <div className="usage__in-force" role="group" aria-label="Usage rules">
      {ignoreUntil !== null && <p>Rules ignored until {at(ignoreUntil)}</p>}
      {computer?.ignored && <p>Rules ignored until there is enough {computer.resource}</p>}
      {/* When the work has stopped, the line below says it. */}
      {limited && !(held && !held.due && stops) && (
        <p>
          {because.join(" · ")}: {inForceText(view)}
        </p>
      )}
      {runs.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {view.kept.length > 0 && <p>Main keeps the {view.kept.join(" and ")} you chose</p>}
      {view.switch && <p>{switchText(view.switch)}</p>}
      {held && <p role="status">{heldText(view, now)}</p>}
      <div className="usage__row">
        {limited ? (
          <Button busy={busy} onClick={() => run(() => control.ignore(projectId, true))}>
            Ignore rules
          </Button>
        ) : (
          (ignoreUntil !== null || computer) && (
            <Button busy={busy} onClick={() => run(() => control.ignore(projectId, false))}>
              Follow again
            </Button>
          )
        )}
        <HeldButtons projectId={projectId} view={view} control={control} busy={busy} run={run} />
      </div>
      {error && <ErrorLine className="widget__note">{error}</ErrorLine>}
    </div>
  );
}
