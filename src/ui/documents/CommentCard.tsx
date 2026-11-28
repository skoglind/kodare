// The comment card and reply box shared by the pull-request and Jira issue documents (D-101): a header row with an
// initial, the author, an optional badge (a review's verdict) and the time, then the body (compact Markdown preview).
// The reply box is a full-width text area with its buttons right-aligned under it.
//
// Posting is an external write (H5, D-131, T-SAFE-04): write → "Preview" (the exact text, rendered as the page's
// comments are) → "Publish to <host>" → exactly one request → the result or the error. Enter and Ctrl+Enter never
// publish (Ctrl+Enter opens the preview); a second click while publishing does nothing; the text stays unless it was
// published; after an unclear failure the next preview warns that the earlier attempt may have been posted.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { visible } from "../../widgets/git/visible";

/** A date as GitHub or Jira gives it (ISO 8601) in the local form; the text itself when it does not parse. */
export function when(iso: string): string {
  const t = Date.parse(iso);
  return Number.isNaN(t) ? visible(iso) : new Date(t).toLocaleString();
}

/** The first letter or digit of a name, upper-cased ("?" when there is none). */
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
  /** ISO 8601. */
  time: string;
  badge?: ReactNode;
  /** Inside a thread: no own border, separated from its neighbours by a line. */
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
          {when(time)}
        </time>
      </header>
      {children && <div className="comment__body">{children}</div>}
    </article>
  );
}

/** What a publish came to, as the reply box shows it (the caller words the message). */
export type PublishOutcome =
  /** Published: the text is cleared. */
  | { kind: "done"; message: string }
  /** Nothing was posted: the text is kept and may be published again. */
  | { kind: "failed"; message: string }
  /** It may or may not have been posted: the text is kept, the next preview warns. */
  | { kind: "unknown"; message: string };

export function ReplyBox({
  label,
  placeholder,
  value,
  onChange,
  host,
  preview,
  onPublish,
  extra,
}: {
  label: string;
  placeholder: string;
  value: string;
  onChange(value: string): void;
  /** Where it is published ("acme.atlassian.net", "github.com"): the publish button names it. */
  host: string;
  /** The text as it will be shown once posted. */
  preview(text: string): ReactNode;
  /** Sends the text once; never called twice for one click. */
  onPublish(text: string): Promise<PublishOutcome>;
  /** Buttons after the preview button (Resolve), shown while writing. */
  extra?: ReactNode;
}) {
  const [mode, setMode] = useState<"write" | "preview" | "publishing">("write");
  const [status, setStatus] = useState<PublishOutcome | null>(null);
  const [uncertain, setUncertain] = useState(false);
  const sending = useRef(false);
  const previewRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const ready = value.trim() !== "";
  // The preview takes the focus: no key in it publishes (Enter on a focused button would).
  useEffect(() => {
    if (mode === "preview") previewRef.current?.focus();
  }, [mode]);
  const openPreview = () => {
    if (!ready) return;
    setStatus(null);
    setMode("preview");
  };
  const back = () => {
    setMode("write");
    requestAnimationFrame(() => textRef.current?.focus());
  };
  const publish = () => {
    if (sending.current || !ready) return;
    sending.current = true;
    const text = value;
    setMode("publishing");
    const thrown = (e: unknown): PublishOutcome => {
      const why = e instanceof Error ? e.message : String(e);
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
          setUncertain(false);
        } else if (outcome.kind === "unknown") setUncertain(true);
        setStatus(outcome);
        setMode("write");
      })
      .finally(() => {
        sending.current = false;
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
          <p className="reply__preview-note">
            Preview — exactly this will be posted to {host} as you. Nothing is sent until you click
            “Publish to {host}”.
          </p>
          <div className="comment comment--preview">
            <div className="comment__body">{preview(value)}</div>
          </div>
          {uncertain && (
            <p className="reply__warning" role="alert">
              An earlier attempt may already have posted this text. Check on {host} before
              publishing again.
            </p>
          )}
        </div>
        <div className="reply__actions">
          <button type="button" disabled={mode === "publishing"} onClick={back}>
            Edit
          </button>
          <button
            type="button"
            className="reply__send"
            disabled={mode === "publishing"}
            title={`Posts this text on ${host} as you, once`}
            onClick={publish}
          >
            {mode === "publishing" ? `Publishing to ${host}…` : `Publish to ${host}`}
          </button>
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
          // Ctrl+Enter opens the preview; nothing here publishes.
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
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
        <span className="reply__hint">Ctrl+Enter previews</span>
        {extra}
        <button
          type="button"
          className="reply__send"
          disabled={!ready}
          title={`Shows exactly what will be posted on ${host}; nothing is sent yet`}
          onClick={openPreview}
        >
          Preview
        </button>
      </div>
    </div>
  );
}
