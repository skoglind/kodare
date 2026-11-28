// A warning for answer versions the user saved in Kodare that are gone or changed (T-M6-08, F-M6-04): the backend
// compares this machine's verified answer records for the current decision file (matched on its hash) with the files
// now in decisions/ (`recordedAnswersLost`). The files stay the source of truth; this only says that an agent removed
// or rewrote an answer, and what is active now.
import type { DecisionDetail } from "../../../ipc/types";
import { dateText } from "./render";

type Lost = DecisionDetail["recordedAnswersLost"][number];

/** The sentence for one lost version, given the version active now (null: none). */
export function lostAnswerText(lost: Lost, active: number | null): string {
  const saved = `Answer version ${lost.version} that you saved in Kodare on ${dateText(lost.recordedAt)}`;
  if (lost.changed) {
    return `${saved} was changed in decisions/ after it was saved; it no longer holds the answer you gave.`;
  }
  if (active !== null && active < lost.version) {
    return `${saved} is missing — the earlier answer (version ${active}) is active again.`;
  }
  if (active === null) {
    return `${saved} is missing — the decision has no valid answer now.`;
  }
  return `${saved} is missing.`;
}

export function LostAnswerBanner({ detail }: { detail: DecisionDetail }) {
  const lost = detail.recordedAnswersLost;
  if (lost.length === 0) return null;
  return (
    <div className="decision__banner decision__banner--warning" role="alert">
      <p className="decision__banner-title">
        {lost.length === 1 ? "An answer you saved is missing" : "Answers you saved are missing"}
      </p>
      {lost.map((l) => (
        <p key={l.version}>{lostAnswerText(l, detail.activeVersion)}</p>
      ))}
      <p>
        Decision files are never changed or removed by Kodare; Claude Code or another program did
        this. Answer again or correct the answer if it still matters.
      </p>
    </div>
  );
}
