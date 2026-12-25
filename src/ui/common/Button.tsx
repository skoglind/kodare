import type { ComponentPropsWithRef } from "react";
import { useFieldNotes } from "./fieldNotes";

/**
 * primary: the view's one main action; danger: deletes, overwrites, drops unsaved work; quiet:
 * beside something more important; icon: a sign alone, named with aria-label.
 */
export type ButtonKind = "normal" | "primary" | "quiet" | "danger" | "icon";

/**
 * `busy`: at work since its last press. It looks disabled and ignores presses but keeps the focus,
 * which WebKit takes from a disabled control. `aria-disabled` does the same for one that its own press uses up.
 */
export function Button({
  kind = "normal",
  busy = false,
  className,
  type = "button",
  onClick,
  "aria-describedby": describedBy,
  ...rest
}: ComponentPropsWithRef<"button"> & { kind?: ButtonKind; busy?: boolean }) {
  const notes = useFieldNotes(describedBy);
  const classes = ["button", kind !== "normal" && `button--${kind}`, className];
  return (
    <button
      type={type}
      className={classes.filter(Boolean).join(" ")}
      {...rest}
      aria-describedby={notes["aria-describedby"]}
      {...(busy ? { "aria-disabled": true, "aria-busy": true } : {})}
      // Prevented: a submit button would send its form.
      onClick={busy || rest["aria-disabled"] === true ? (e) => e.preventDefault() : onClick}
    />
  );
}
