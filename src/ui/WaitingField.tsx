import { useStore } from "zustand";
import { sinceText } from "../state/claudeWaiting";
import { spokenWaits, waitsText, waitTitle, type Wait } from "../state/waits";
import type { WayBack } from "../state/wayBack";
import { visible } from "../text/visible";
import { useReleasedEnter } from "./releasedEnter";
import { StatusBox } from "./StatusBox";

const SHOWN = 12;

export interface WaitingFieldProps {
  waits: readonly Wait[];
  activeId: string | null;
  go(wait: Wait): void;
  back?: WayBack;
}

const kindText = (w: Wait): string | null =>
  w.kind === "decision"
    ? w.stops
      ? "Decision, stops work"
      : "Decision"
    : w.kind === "review"
      ? "To review"
      : null;

function Row({ wait: w, go }: { wait: Wait; go(): void }) {
  const enter = useReleasedEnter(go);
  const facts = [
    kindText(w),
    visible(w.project.name),
    w.since === null ? null : sinceText({ since: w.since }),
  ];
  return (
    <li>
      <button
        type="button"
        className={`waits__row${w.stops ? " waits__row--stops" : ""}`}
        onClick={go}
        {...enter}
      >
        <span className="waits__title">{visible(waitTitle(w))}</span>
        <span className="status-box__more">{facts.filter(Boolean).join(" · ")}</span>
      </button>
    </li>
  );
}

function BackField({ back }: { back: WayBack }) {
  const from = useStore(back.store, (s) => (s.inView ? null : s.from));
  if (!from) return null;
  return (
    <button
      type="button"
      className="statusbar__field statusbar__button statusbar__back"
      data-fit="back"
      onClick={back.go}
    >
      Back to {visible(from.name)}
    </button>
  );
}

export function WaitingField({ waits, activeId, go, back }: WaitingFieldProps) {
  const text = waitsText(waits);
  return (
    <>
      {/* Always there: a region that appears with its text is not announced reliably. */}
      <span className="visually-hidden" aria-live="polite" aria-atomic="true">
        {visible(spokenWaits(waits, activeId))}
      </span>
      {text !== "" && (
        <StatusBox
          fit="waiting"
          className={`statusbar__waits${waits.some((w) => w.stops) ? " statusbar__waits--stops" : ""}`}
          title="What waits for you, in all open projects"
          label="Waiting for you"
          content={waits}
          box={(close) => (
            <>
              <ul className="waits">
                {waits.slice(0, SHOWN).map((w) => (
                  <Row
                    key={`${w.project.id}\n${w.item?.id ?? ""}`}
                    wait={w}
                    go={() => {
                      close();
                      go(w);
                    }}
                  />
                ))}
              </ul>
              {waits.length > SHOWN && (
                <p className="status-box__note">and {waits.length - SHOWN} more</p>
              )}
            </>
          )}
        >
          {text}
        </StatusBox>
      )}
      {back && <BackField back={back} />}
    </>
  );
}
