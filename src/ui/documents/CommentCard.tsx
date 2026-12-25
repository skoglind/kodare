// Posting is an external write: preview, then an explicit "Publish to <host>", then exactly one
// request. Enter and Ctrl+Enter never publish.
import { commandKey } from "../../state/platform";
import { Button } from "../common/Button";
import { errorText } from "../../ipc/errors";
import { keyText } from "../../state/shortcuts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { visible } from "../../text/visible";
import { useKeptDraft, useKeptSend } from "./keptRemote";
import type { RemoteView } from "../../state/viewState";
import { MarkdownPreview } from "./markdown/MarkdownPreview";
import { stampText } from "../../text/stamp";
import { ErrorLine } from "../common/loadStates";

const noImages = () => Promise.reject(new Error("images are not loaded from remote text"));

/**
 * Text written by others: no images, no diagrams, no project file to follow, links only through
 * `openUrl`. The one place that sets this up.
 */
export function RemoteText({
  projectId,
  title,
  text,
  openUrl,
  notify,
  compact = false,
}: {
  projectId: string;
  title: string;
  text: string;
  openUrl(url: string): Promise<void>;
  notify(text: string): void;
  compact?: boolean;
}) {
  return (
    <MarkdownPreview
      projectId={projectId}
      title={title}
      path={null}
      text={text}
      readImage={noImages}
      openUrl={openUrl}
      openDocument={() => undefined}
      notify={notify}
      scrollTop={0}
      onScroll={() => undefined}
      compact={compact}
      diagrams={false}
    />
  );
}

export function initial(name: string): string {
  const m = /[\p{L}\p{N}]/u.exec(name);
  return m ? m[0].toUpperCase() : "?";
}

export function CommentCard({
  author,
  time,
  badge,
  flat = false,
  children,
}: {
  author: string;
  time: string;
  badge?: ReactNode;
  flat?: boolean;
  children?: ReactNode;
}) {
  return (
    <article className={`comment${flat ? " comment--flat" : ""}`}>
      <header className="comment__head">
        <span className="comment__avatar" aria-hidden="true">
          {initial(author)}
        </span>
        <span className="comment__author">{visible(author)}</span>
        {badge}
        <time className="comment__time" dateTime={time}>
          {stampText(time)}
        </time>
      </header>
      {children && <div className="comment__body">{children}</div>}
    </article>
  );
}

export type PublishOutcome =
  | { kind: "done"; message: string }
  /** Nothing was posted: the text may be published again. */
  | { kind: "failed"; message: string }
  /** It may or may not have been posted: the text is kept, the next preview warns. */
  | { kind: "unknown"; message: string };

export function ReplyBox({
  label,
  placeholder,
  host,
  preview,
  onPublish,
  extra,
  kept,
  box,
}: {
  label: string;
  placeholder: string;
  host: string;
  preview(text: string): ReactNode;
  /** Sends the text once; never called twice for one click. */
  onPublish(text: string): Promise<PublishOutcome>;
  extra?: ReactNode;
  /** Documents mounts only the active tab, so the text and the publishing state are kept here. */
  kept: RemoteView;
  box: string;
}) {
  const [shown, setMode] = useState<"write" | "preview">("write");
  const [value, onChange] = useKeptDraft(kept, box);
  const [{ sending, status, uncertain }, send] = useKeptSend(kept, box);
  const mode = sending ? "publishing" : shown;
  const previewRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const ready = value.trim() !== "";
  // The preview takes the focus: Enter on a focused button would publish.
  useEffect(() => {
    if (mode === "preview") previewRef.current?.focus();
  }, [mode]);
  const openPreview = () => {
    if (!ready) return;
    send({ status: null });
    setMode("preview");
  };
  const back = () => {
    setMode("write");
    requestAnimationFrame(() => textRef.current?.focus());
  };
  const publish = () => {
    if (kept.sends.get(box)?.sending || !ready) return;
    const text = value;
    send({ sending: true });
    const thrown = (e: unknown): PublishOutcome => {
      const why = errorText(e);
      return {
        kind: "unknown",
        message: `Result unknown — check ${host} before posting again (${why}).`,
      };
    };
    onPublish(text)
      .catch(thrown)
      .then((outcome) => {
        if (outcome.kind === "done") {
          onChange("");
          send({ sending: false, uncertain: false, status: outcome });
        } else if (outcome.kind === "unknown")
          send({ sending: false, uncertain: true, status: outcome });
        else send({ sending: false, status: outcome });
        setMode("write");
      });
  };
  if (mode !== "write")
    return (
      <div className="reply">
        <div
          ref={previewRef}
          className="reply__preview"
          role="region"
          aria-label={`Preview: ${label}`}
          tabIndex={-1}
          onKeyDown={(e) => {
            if (e.key === "Escape" && mode === "preview") {
              e.preventDefault();
              back();
            }
          }}
        >
          <p className="reply__preview-note">This will be posted to {host} as you.</p>
          <div className="comment comment--preview">
            <div className="comment__body">{preview(value)}</div>
          </div>
          {uncertain && (
            <ErrorLine className="reply__warning">
              This text may already be posted. Check {host} before you publish again.
            </ErrorLine>
          )}
        </div>
        <div className="reply__actions">
          <Button busy={mode === "publishing"} onClick={back}>
            Edit
          </Button>
          <Button kind="primary" busy={mode === "publishing"} onClick={publish}>
            {mode === "publishing" ? `Publishing to ${host}…` : `Publish to ${host}`}
          </Button>
        </div>
      </div>
    );
  return (
    <div className="reply">
      <textarea
        ref={textRef}
        className="reply__text"
        aria-label={label}
        placeholder={placeholder}
        value={value}
        rows={value.includes("\n") ? 5 : 3}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && commandKey(e)) {
            e.preventDefault();
            openPreview();
          }
        }}
      />
      {status && (
        <p
          className={`reply__status reply__status--${status.kind}`}
          role={status.kind === "done" ? "status" : "alert"}
        >
          {status.message}
        </p>
      )}
      <div className="reply__actions">
        {extra}
        <Button disabled={!ready} title={keyText("Preview (Mod+Enter)")} onClick={openPreview}>
          Preview
        </Button>
      </div>
    </div>
  );
}
