import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { Button } from "./common/Button";
import { expires as expiring, expiryMs, type Notice, type NoticeLevel } from "../state/notices";

const LEVEL_WORD: Record<NoticeLevel, string> = {
  success: "Done: ",
  info: "Info: ",
  warning: "Warning: ",
  error: "Error: ",
};

/** A shape besides the colour (WCAG 1.4.1). */
const ICON: Record<NoticeLevel, string> = {
  success: "\u2713",
  info: "i",
  warning: "!",
  error: "\u203c",
};

/** What goes by itself; what stays is in the strip (`NoticeStrip.tsx`). */
export function Notices({
  notices,
  onDismiss,
  onDismissAll,
  children,
}: {
  notices: readonly Notice[];
  onDismiss(id: number): void;
  onDismissAll?(): void;
  children?: ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const held = hovered || focused;
  const area = useRef<HTMLDivElement>(null);
  // A removed notice may take the focus or the pointer with it without a blur or a pointer leave.
  useEffect(() => {
    setFocused(area.current?.contains(document.activeElement) ?? false);
    if (notices.length === 0) setHovered(false);
  }, [notices]);
  return (
    <div
      ref={area}
      className="notices selectable"
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(e: FocusEvent<HTMLDivElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(false);
      }}
    >
      {onDismissAll && notices.length >= 2 && (
        <Button
          className="notices__dismiss-all"
          aria-label={`Dismiss all ${notices.length} notices`}
          onClick={onDismissAll}
        >
          Dismiss all
        </Button>
      )}
      <div className="notices__group" role="status" aria-live="polite">
        {notices.map((n) => (
          <NoticeRow key={n.id} notice={n} held={held} onDismiss={onDismiss} />
        ))}
        {children}
      </div>
    </div>
  );
}

export function NoticeRow({
  notice: n,
  held,
  onDismiss,
}: {
  notice: Notice;
  held: boolean;
  onDismiss(id: number): void;
}) {
  const timed = expiring(n.level) && !n.action?.stays;
  const expires = timed && !held;
  const ms = expiryMs(n.level);
  useEffect(() => {
    if (!expires) return;
    const timer = setTimeout(() => onDismiss(n.id), ms);
    return () => clearTimeout(timer);
  }, [expires, ms, n.id, onDismiss]);
  return (
    <div className={`notice notice--${n.level}`} data-level={n.level}>
      <span className="notice__icon" aria-hidden="true">
        {ICON[n.level]}
      </span>
      <span className="visually-hidden">{LEVEL_WORD[n.level]}</span>
      <span className="notice__text">{n.text}</span>
      {n.action && (
        <Button
          onClick={() => {
            onDismiss(n.id);
            n.action!.run();
          }}
        >
          {n.action.label}
        </Button>
      )}
      <Button
        kind="icon"
        className="notice__dismiss"
        aria-label="Dismiss notice"
        onClick={() => onDismiss(n.id)}
      >
        ×
      </Button>
      {/* Held, the bar is full and still: the time starts again when the pointer and the focus
         leave. */}
      {timed && (
        <span
          key={expires ? "running" : "held"}
          className={`notice__countdown${expires ? " notice__countdown--running" : ""}`}
          style={{ animationDuration: `${ms}ms` }}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
