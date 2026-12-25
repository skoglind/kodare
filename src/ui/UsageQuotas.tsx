import type { UsageSnapshot } from "../ipc/types";
import { whenText } from "../text/when";
import { hasReset, USAGE_NEAR } from "../state/usageLevel";

function Quota({
  label,
  name,
  window: w,
  snapshot,
  now,
}: {
  label: string;
  name: string;
  window: UsageSnapshot["fiveHour"];
  snapshot: UsageSnapshot;
  now: number;
}) {
  if (!w || w.usedPercentage === null) return null;
  const used = Math.min(100, Math.max(0, Math.round(w.usedPercentage)));
  const old = hasReset(snapshot, w, now);
  const reset = w.resetsAt === null || old ? null : whenText(w.resetsAt * 1000, new Date(now));
  return (
    <>
      <dt>{label}</dt>
      <dd>
        <span
          role="meter"
          aria-label={`${name} quota used`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={used}
          aria-valuetext={`${used}% used${old ? ", old" : ""}`}
          className={`claude__meter${used >= USAGE_NEAR && !old ? " claude__meter--high" : ""}`}
        >
          <span className="claude__meter-fill" style={{ width: `${used}%` }} />
        </span>
        <span>
          {used}% used{old && " (old)"}
        </span>
        <span className="usage__muted">{reset !== null && `resets ${reset}`}</span>
      </dd>
    </>
  );
}

/** Null: no figures yet. */
export function UsageQuotas({ snapshot, now }: { snapshot: UsageSnapshot | null; now: number }) {
  if (!snapshot || (!snapshot.fiveHour && !snapshot.sevenDay)) return null;
  const of = { snapshot, now };
  return (
    <dl className="usage__quotas">
      <Quota label="5 h" name="5-hour" window={snapshot.fiveHour} {...of} />
      <Quota label="7 d" name="7-day" window={snapshot.sevenDay} {...of} />
    </dl>
  );
}
