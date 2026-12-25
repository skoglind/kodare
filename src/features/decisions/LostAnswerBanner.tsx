// The backend compares this machine's verified answer records with the files now in decisions/. The
// files stay the source of truth: this only says that an answer was removed or rewritten.
import type { DecisionDetail } from "../../ipc/types";
import { stampText } from "../../text/stamp";

type Lost = DecisionDetail["recordedAnswersLost"][number];

/** `active` null: no version is active now. */
function lostAnswerText(lost: Lost, active: number | null): string {
  const saved = `Version ${lost.version} (${stampText(lost.recordedAt)})`;
  if (lost.changed) return `${saved}: changed`;
  if (active !== null && active < lost.version)
    return `${saved}: missing, so version ${active} counts again`;
  if (active === null) return `${saved}: missing, no valid answer now`;
  return `${saved}: missing`;
}

export function LostAnswerBanner({ detail }: { detail: DecisionDetail }) {
  const lost = detail.recordedAnswersLost;
  if (lost.length === 0) return null;
  return (
    <div className="decision__banner decision__banner--warning" role="alert">
      <p className="decision__banner-title">
        Your saved answer was changed or removed outside Kodare
      </p>
      {lost.map((l) => (
        <p key={l.version}>{lostAnswerText(l, detail.activeVersion)}</p>
      ))}
      <p>
        {detail.activeVersion === null
          ? "Answer it again below."
          : "Check the answer below, and correct it if it is wrong."}
      </p>
    </div>
  );
}
