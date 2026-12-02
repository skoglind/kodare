// One look for Kodare's own questions, confirmations and gates (T-UI-01, D-142): a card with a tone (accent, warning
// or danger border, left bar and tint), a coloured title, the text, then the answers below it — one coloured primary
// (green to allow / run / trust, red for what destroys or ends something, blue for a plain confirmation) and neutral
// secondaries. The safest answer takes the focus where the question is a destructive or security one (`autoFocus` on
// that button); Escape answers Cancel where there is one (`onEscape`). Order (UX-21): the primary answer first, the
// other answers after it, Cancel (or the safe "Keep …") last — whichever has the focus.
//
// `modal`: a blocking question over the window (role alertdialog, the backdrop, Tab kept inside: Dialog). Otherwise a
// non-blocking card in place (role group); `centred` puts it in the middle of the area it replaces (max ~480px).
import { useId, type ComponentPropsWithRef, type ReactNode } from "react";
import { Dialog } from "../Dialog";

export type DialogTone = "info" | "warning" | "danger";
/** success: allow / run / trust; danger: delete, overwrite, close without saving; accent: a plain confirmation. */
export type DialogButtonKind = "success" | "danger" | "accent" | "neutral";

export function dialogToneClass(tone: DialogTone): string {
  return `dialog-card dialog-card--${tone}`;
}

export function DialogButton({
  kind = "neutral",
  className,
  type = "button",
  ...rest
}: ComponentPropsWithRef<"button"> & { kind?: DialogButtonKind }) {
  return (
    <button
      type={type}
      className={`dialog-card__button dialog-card__button--${kind}${className ? ` ${className}` : ""}`}
      {...rest}
    />
  );
}

export interface DialogCardProps {
  tone?: DialogTone;
  /** The question, shown first in the tone's colour; names the card unless `label` does. */
  title?: ReactNode;
  /** The accessible name when it is not the title (kept names: "Trust this project", "Open link"). */
  label?: string;
  /** The title's id when a caller needs a stable one; otherwise one is made. */
  titleId?: string;
  /** The answers, below the text: DialogButton, the primary first. */
  actions: ReactNode;
  /** A blocking question over the window (alertdialog, backdrop, focus kept inside). */
  modal?: boolean;
  /** In the middle of the area it sits in (a gate that replaces a content area). Not with `modal`. */
  centred?: boolean;
  /** Escape answers this (Cancel); a modal needs one. */
  onEscape?(): void;
  /** Extra classes on the card (kept hooks such as `trust-notice`). */
  className?: string;
  /** Extra classes on the centring host (`centred`). */
  hostClassName?: string;
  /** Shown after the answers (an error). */
  after?: ReactNode;
  /** The text. */
  children?: ReactNode;
}

export function DialogCard({
  tone = "info",
  title,
  label,
  titleId,
  actions,
  modal = false,
  centred = false,
  onEscape,
  className,
  hostClassName,
  after,
  children,
}: DialogCardProps) {
  const madeId = useId();
  const headId = titleId ?? `${madeId}-title`;
  const bodyId = `${madeId}-body`;
  const hasTitle = title !== undefined && title !== null;
  const hasBody = children !== undefined && children !== null && children !== false;
  const content = (
    <>
      {hasTitle && (
        <p id={headId} className="dialog-card__title">
          {title}
        </p>
      )}
      {hasBody && (
        <div id={bodyId} className="dialog-card__body">
          {children}
        </div>
      )}
      <div className="dialog-card__actions">{actions}</div>
      {after}
    </>
  );
  const classes = `${dialogToneClass(tone)}${className ? ` ${className}` : ""}`;
  if (modal)
    return (
      <Dialog
        role="alertdialog"
        labelId={headId}
        label={label}
        describedBy={hasBody ? bodyId : undefined}
        onEscape={() => onEscape?.()}
        className={classes}
      >
        {content}
      </Dialog>
    );
  const card = (
    <div
      className={classes}
      role="group"
      aria-label={label}
      aria-labelledby={label === undefined && hasTitle ? headId : undefined}
      aria-describedby={hasBody ? bodyId : undefined}
      onKeyDown={
        onEscape &&
        ((e) => {
          if (e.key !== "Escape") return;
          e.preventDefault();
          e.stopPropagation();
          onEscape();
        })
      }
    >
      {content}
    </div>
  );
  return centred ? (
    <div className={`dialog-card-host${hostClassName ? ` ${hostClassName}` : ""}`}>{card}</div>
  ) : (
    card
  );
}
