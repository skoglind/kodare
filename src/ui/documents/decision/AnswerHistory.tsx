// A decision's answer versions (H9, D-158, D-163; AC-M7-03): the active one first, then the earlier ones marked
// "Replaced", each with its time, who/where it came from in D-159's words ("Answered in Kodare", "Answered
// automatically by Claude Code", "External — no Kodare record on this machine"), the reason for a correction (the
// answer's note), what it answered, and an invalid version's problems.
import type { AnswerVersion, DecisionDetail, DecisionProblem } from "../../../ipc/types";
import { DecisionMarkdown } from "./DecisionMarkdown";
import type { TextLinks } from "./QuestionCard";
import {
  dateText,
  optionsOf,
  provenanceOf,
  provenanceText,
  versionsInOrder,
  visible,
} from "./render";

const STATE_TEXT: Record<AnswerVersion["state"], string> = {
  active: "Current answer",
  replaced: "Replaced",
  invalid: "Invalid — not used",
};

export function AnswerHistory({ detail, links }: { detail: DecisionDetail; links: TextLinks }) {
  const versions = versionsInOrder(detail);
  return (
    <ol className="decision-versions" aria-label="Answer versions">
      {versions.map((v) => (
        <Version key={`${v.version}-${v.file}`} detail={detail} v={v} links={links} />
      ))}
    </ol>
  );
}

function Version({
  detail,
  v,
  links,
}: {
  detail: DecisionDetail;
  v: AnswerVersion;
  links: TextLinks;
}) {
  const a = v.answer;
  const prov = provenanceText(provenanceOf(detail, v), v.answeredBy, a?.countdown_seconds);
  const when = v.answeredAt ?? a?.answered_at ?? null;
  return (
    <li
      className={`decision-ver decision-ver--${v.state}`}
      aria-label={`Version ${v.version}, ${STATE_TEXT[v.state]}`}
    >
      <div className="decision-ver__head">
        <span className="decision-ver__n">Version {v.version}</span>
        <span className={`decision-ver__state decision-ver__state--${v.state}`}>
          {STATE_TEXT[v.state]}
        </span>
        {when && (
          <time className="decision-ver__time" dateTime={when}>
            {dateText(when)}
          </time>
        )}
      </div>
      {v.state !== "invalid" && (
        <p className={`decision-prov decision-prov--${prov.kind}`}>
          <span className="decision-prov__label">{prov.label}</span>
          {prov.explain && <span className="decision-prov__explain"> — {prov.explain}</span>}
        </p>
      )}
      {a?.note !== undefined && (
        <div className="decision-ver__note">
          <span className="decision-ver__note-label">
            {v.version > 1 ? "Reason for the correction" : "Note"}
          </span>
          <DecisionMarkdown text={a.note} {...links} />
        </div>
      )}
      {a && detail.decision && (
        <dl className="decision-ver__answers">
          {detail.decision.questions.map((q) => {
            const x = a.answers.find((y) => y.question_id === q.id);
            const labels = (x?.option_ids ?? []).map(
              (id) => optionsOf(q).find((o) => o.id === id)?.label ?? id,
            );
            if (x?.other_text !== undefined) labels.push(`Other: ${x.other_text}`);
            if (x?.text !== undefined) labels.push(x.text);
            return (
              <div key={q.id} className="decision-ver__row">
                <dt>{visible(q.header)}</dt>
                <dd>
                  {labels.length > 0 ? (
                    labels.map(visible).join(", ")
                  ) : (
                    <span className="decision-q__placeholder">not answered</span>
                  )}
                  {x?.comment !== undefined && (
                    <span className="decision-ver__comment"> — “{visible(x.comment)}”</span>
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {v.problems.length > 0 && <Problems problems={v.problems} file={v.file} />}
      {v.state === "invalid" && v.problems.length === 0 && (
        <p className="decision-q__placeholder">
          {visible(v.file)} is not a usable answer version
          {v.reasons.length > 0 ? ` (${v.reasons.join(", ")})` : ""}.
        </p>
      )}
    </li>
  );
}

/** A file's validation problems: code, where, message, line:column (AC-M7-03). */
export function Problems({ problems, file }: { problems: DecisionProblem[]; file: string }) {
  return (
    <ul className="decision-problems" aria-label={`Problems in ${visible(file)}`}>
      {problems.map((p, i) => (
        <li key={i}>
          <code className="decision-problems__code">{visible(p.code)}</code>{" "}
          {p.path && <code className="decision-problems__path">{visible(p.path)}</code>}
          {" — "}
          {visible(p.message)}
          {p.line !== null && (
            <span className="decision-problems__at">
              {" "}
              (line {p.line}
              {p.column !== null ? `, column ${p.column}` : ""})
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
