// The bar at an open picture in `.kodare/pictures/`: approve or reject it, send the agent a comment on it, or remove it.
import { commandKey } from "../../state/platform";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import type { PictureList, PictureVerdict } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import type { Source } from "../../state/sources";
import { keyText } from "../../state/shortcuts";
import { shownBaseName } from "../../state/wirePath";
import { visible } from "../../text/visible";
import { BinIcon } from "../../ui/common/BinIcon";
import { Button } from "../../ui/common/Button";
import { useAction } from "../../ui/useAction";
import { useFormText } from "../../ui/useFormText";
import { commentBox } from "./commentBox";
import { takeExpected } from "./pasted";
import type { PictureReviews } from "./reviews";
import { ErrorLine } from "../../ui/common/loadStates";

/** `MAX_COMMENT` in src-tauri/src/pictures.rs. */
const MAX_COMMENT = 1_000;

const VERDICTS = [
  { verdict: "approved", sign: "✓", label: "Approve" },
  { verdict: "rejected", sign: "✗", label: "Reject" },
] as const;
const DONE = { approved: "Approved", rejected: "Rejected", sent: "Sent" } as const;

interface PictureReviewProps {
  projectId: string;
  path: string;
  reviews: PictureReviews;
  /** It is in the trash. */
  onTrashed(): void;
}

export function PictureReview(props: PictureReviewProps) {
  const source = props.reviews.source(props.projectId);
  return source && <ReviewBar key={props.path} {...props} source={source} />;
}

function ReviewBar({
  projectId,
  path,
  reviews,
  onTrashed,
  source,
}: PictureReviewProps & { source: Source<PictureList> }) {
  const agent = useAgent(projectId);
  const list = useStore(source.store, (s) => s.data);
  useEffect(() => source.show(), [source]);
  const [comment, setComment] = useFormText(projectId, commentBox(path));
  /** Reject was pressed without a comment: it waits for one, or for Send. */
  const [rejecting, setRejecting] = useState(false);
  const [said, setSaid] = useState("");
  const { busy, error, run } = useAction();
  const field = useRef<HTMLTextAreaElement>(null);
  const picture = list?.pictures.find((p) => p.path === path);
  const ready = picture !== undefined;
  useEffect(() => {
    if (ready && takeExpected(projectId, path)) field.current?.focus();
  }, [ready, projectId, path]);
  // Not among those listed.
  if (list && !picture) return null;
  const review = picture?.review ?? null;
  const { told } = agent.abilities;
  const written = comment.trim() !== "";
  const chosen: PictureVerdict = rejecting ? "rejected" : (review?.verdict ?? "sent");
  const canSend = written || rejecting;

  const send = (verdict: PictureVerdict | null) => {
    if (!picture) return;
    setSaid("");
    run(
      () => reviews.review(projectId, picture, verdict, verdict === null ? "" : comment),
      () => {
        if (verdict !== null) setComment((now) => (now === comment ? "" : now));
        setRejecting(false);
        setSaid(verdict === null ? "Taken back." : `${DONE[verdict]}. ${agent.name} will be told.`);
      },
    );
  };
  const press = (verdict: PictureVerdict) => {
    if (rejecting && verdict === "rejected") {
      setRejecting(false);
      return;
    }
    if (!written && verdict === review?.verdict) {
      send(null);
      return;
    }
    if (!written && verdict === "rejected") {
      setSaid("");
      setRejecting(true);
      field.current?.focus();
      return;
    }
    send(verdict);
  };

  return (
    <fieldset
      className="picture-review"
      aria-label={told ? `Your verdict for ${agent.name}` : "This picture"}
    >
      {told && (
        <>
          {VERDICTS.map(({ verdict, sign, label }) => {
            const undoes = review?.verdict === verdict && !written && !rejecting;
            return (
              <Button
                key={verdict}
                className={`picture-review__verdict picture-review__verdict--${verdict}`}
                aria-pressed={chosen === verdict}
                busy={busy}
                disabled={!picture}
                title={undoes ? "Take your verdict back" : undefined}
                onClick={() => press(verdict)}
              >
                <span aria-hidden="true">{sign}</span> {undoes ? `${DONE[verdict]} · Undo` : label}
              </Button>
            );
          })}
          <textarea
            ref={field}
            className="reply__text picture-review__comment"
            rows={1}
            maxLength={MAX_COMMENT}
            aria-label={`Comment for ${agent.name}`}
            placeholder={rejecting ? "What should be different?" : `Comment for ${agent.name}`}
            value={comment}
            readOnly={busy}
            disabled={!picture}
            onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || !commandKey(e)) return;
              e.preventDefault();
              if (canSend) send(chosen);
            }}
          />
          <Button
            busy={busy}
            disabled={!canSend}
            title={canSend ? keyText("Send (Mod+Enter)") : "Write a comment first"}
            onClick={() => send(chosen)}
          >
            Send
          </Button>
        </>
      )}
      <Button
        kind="icon"
        aria-label={`Move ${shownBaseName(path)} to the trash`}
        title="Move to trash"
        busy={busy}
        disabled={!picture}
        onClick={() => run(() => reviews.trash(projectId, path), onTrashed)}
      >
        <BinIcon className="picture-review__bin" />
      </Button>
      {told && review && review.comment !== "" && (
        <p className="picture-review__note">Your comment: {visible(review.comment)}</p>
      )}
      <p className="picture-review__note" role="status">
        {rejecting ? "Write what is wrong and send it, or send it as it is." : said}
      </p>
      {error !== null && <ErrorLine className="picture-review__note">{visible(error)}</ErrorLine>}
    </fieldset>
  );
}
