// Order: the primary answer first, Cancel (or the safe "Keep …") last. The safest answer takes the
// focus where the question is a destructive or security one.
import { useId, useRef, type ReactNode } from "react";
import { visible } from "../../text/visible";
import { useToldWhenShown } from "../announce";
import { Dialog } from "../Dialog";
import { Button, type ButtonKind } from "./Button";
import { dialogToneClass, type DialogTone } from "./dialogTone";
import { ErrorLine } from "./loadStates";

export type { DialogTone };
interface DialogCardProps {
  tone?: DialogTone;
  /** Names the card unless `label` does. */
  title?: ReactNode;
  label?: string;
  /** When a caller needs a stable one. */
  titleId?: string;
  actions: ReactNode;
  /** A blocking question over the window: alertdialog, backdrop, focus kept inside. */
  modal?: boolean;
  /** Of a modal: "dialog" when it asks nothing that must be read first; its text is then no description. */
  role?: "dialog" | "alertdialog";
  /** In the middle of the area it replaces. Not with `modal`. */
  centred?: boolean;
  /** Escape answers this (Cancel); a modal needs one. */
  onEscape?(): void;
  className?: string;
  hostClassName?: string;
  /** Said below the answers. */
  error?: string | null;
  /** Read out with the title in place of the body: WebKitGTK leaves lists out of a description. */
  spoken?: string;
  children?: ReactNode;
}

export function DialogCard({
  tone = "info",
  title,
  label,
  titleId,
  actions,
  modal = false,
  role = "alertdialog",
  centred = false,
  onEscape,
  className,
  hostClassName,
  error = null,
  spoken,
  children,
}: DialogCardProps) {
  const madeId = useId();
  const inPlace = useRef<HTMLFieldSetElement>(null);
  const head = useRef<HTMLParagraphElement>(null);
  useToldWhenShown(inPlace, head, { idle: true });
  const headId = titleId ?? `${madeId}-title`;
  const bodyId = `${madeId}-body`;
  const hasTitle = title !== undefined && title !== null;
  const spokenId = `${madeId}-spoken`;
  const hasBody = children !== undefined && children !== null && children !== false;
  const describedBy = spoken !== undefined ? spokenId : hasBody ? bodyId : undefined;
  const content = (
    <>
      {spoken !== undefined && (
        <p id={spokenId} hidden>
          {spoken}
        </p>
      )}
      {hasTitle && (
        <p ref={head} id={headId} className="dialog-card__title">
          {title}
        </p>
      )}
      {hasBody && (
        <div id={bodyId} className="dialog-card__body">
          {children}
        </div>
      )}
      {/* A block around the row: a group whose end is a flex box in a flex box ends WebKitGTK's web
          process when a screen reader asks for the style there. */}
      <div className="dialog-card__foot">
        <div className="dialog-card__actions">{actions}</div>
      </div>
      {error !== null && <ErrorLine>{visible(error)}</ErrorLine>}
    </>
  );
  const classes = `${dialogToneClass(tone)}${className ? ` ${className}` : ""}`;
  if (modal)
    return (
      <Dialog
        role={role}
        labelId={headId}
        label={label}
        describedBy={role === "alertdialog" ? describedBy : undefined}
        onEscape={() => onEscape?.()}
        tone={tone}
        className={className}
      >
        {content}
      </Dialog>
    );
  const card = (
    // WebKitGTK gives Orca the name of a fieldset, not of another element with the role group.
    <fieldset
      ref={inPlace}
      className={classes}
      aria-label={label}
      aria-labelledby={label === undefined && hasTitle ? headId : undefined}
      aria-describedby={describedBy}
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
    </fieldset>
  );
  return centred ? (
    <div className={`dialog-card-host${hostClassName ? ` ${hostClassName}` : ""}`}>{card}</div>
  ) : (
    card
  );
}

interface ConfirmCardProps extends Omit<DialogCardProps, "actions" | "onEscape"> {
  confirm: ReactNode;
  /** "Cancel" unless it names what is kept. */
  cancel?: ReactNode;
  /** primary when the action destroys nothing. */
  kind?: ButtonKind;
  busy?: boolean;
  onConfirm(): void;
  /** Cancel and Escape both do this. */
  onCancel(): void;
}

/**
 * The safe answer is last and focused, so Enter destroys nothing. Questions with more answers build
 * their own `actions`.
 */
export function ConfirmCard({
  confirm,
  cancel = "Cancel",
  kind = "danger",
  busy,
  onConfirm,
  onCancel,
  ...card
}: ConfirmCardProps) {
  return (
    <DialogCard
      {...card}
      onEscape={onCancel}
      actions={
        <>
          <Button kind={kind} busy={busy} onClick={onConfirm}>
            {confirm}
          </Button>
          <Button autoFocus onClick={onCancel}>
            {cancel}
          </Button>
        </>
      }
    />
  );
}
