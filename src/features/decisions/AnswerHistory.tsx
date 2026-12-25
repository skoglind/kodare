// The active version first, then the earlier ones marked "Replaced".
import type { AnswerVersion, DecisionDetail, DecisionProblem } from "../../ipc/types";
import { DecisionMarkdown } from "../../ui/documents/markdown/DecisionMarkdown";
import { stampText } from "../../text/stamp";
import type { TextLinks } from "./QuestionCard";
import { optionsOf, provenanceOf, provenanceText, versionsInOrder, visible } from "./render";
import { useAgent } from "../../state/agents";

const STATE_TEXT: Record<AnswerVersion["state"], string> = {
  active: "Current answer",
  replaced: "Replaced",
  invalid: "Invalid — not used",
};

export function AnswerHistory({
  projectId,
  detail,
  links,
}: {
  projectId: string;
  detail: DecisionDetail;
  links: TextLinks;
}) {
  const agent = useAgent(projectId).name;
  const versions = versionsInOrder(detail);
  return (
    <ol className="decision-versions" aria-label="Answer versions">
      {versions.map((v) => (
        <Version key={`${v.version}-${v.file}`} agent={agent} detail={detail} v={v} links={links} />
      ))}
    </ol>
  );
}

function Version({
  agent,
  detail,
  v,
  links,
}: {
  agent: string;
  detail: DecisionDetail;
  v: AnswerVersion;
  links: TextLinks;
}) {
  const a = v.answer;
  const prov = provenanceText(provenanceOf(detail, v), v.answeredBy, agent, a?.countdown_seconds);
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
            {stampText(when)}
          </time>
        )}
      </div>
      {v.state !== "invalid" && (
        <p className={`decision-prov decision-prov--${prov.kind}`}>
          <span className="decision-prov__label">{prov.label}</span>
          {prov.explain && <span className="decision-prov__explain"> ({prov.explain})</span>}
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
      {a?.x_said_in_chat !== undefined && (
        <div className="decision-ver__note">
          <span className="decision-ver__note-label">Said in the chat</span>
          <p className="decision-ver__said">{visible(a.x_said_in_chat)}</p>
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
                <dt>{visible(q.prompt)}</dt>
                <dd>
                  {labels.length > 0 ? (
                    labels.map(visible).join(", ")
                  ) : (
                    <div className="decision-q__placeholder">Not answered</div>
                  )}
                  {x?.comment !== undefined && (
                    <div className="decision-ver__comment"> — “{visible(x.comment)}”</div>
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
