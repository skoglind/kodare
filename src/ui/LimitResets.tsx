import type { LimitReset, LimitResets as Resets } from "../ipc/types";
import { whenText } from "../text/when";

function resetText({ left, untilMs, fiveHour, sevenDay }: LimitReset, now: number): string {
  const windows = [fiveHour ? "5 h" : null, sevenDay ? "7 d" : null].filter(Boolean).join(" and ");
  return [
    `${left} limit ${left === 1 ? "reset" : "resets"} left`,
    windows && ` (${windows})`,
    untilMs !== null && `, use by ${whenText(untilMs, new Date(now))}`,
  ]
    .filter(Boolean)
    .join("");
}

/** Text only: the user uses a reset in Claude Code. */
export function LimitResets({ resets, now }: { resets?: Resets | null; now: number }) {
  const left = resets?.resets.filter((r) => r.untilMs === null || r.untilMs > now) ?? [];
  if (!resets || left.length === 0) return null;
  return (
    <div className="usage__resets">
      <ul>
        {left.map((r, i) => (
          <li key={i}>{resetText(r, now)}</li>
        ))}
      </ul>
    </div>
  );
}
