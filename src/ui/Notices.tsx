// The notice area at the bottom right (T-INV-59, UX-10): the short text notices with their level's look (info,
// success), then the cards (a new version, decisions). Errors are announced at once (`role="alert"`), info and warnings
// politely (`role="status"`). Info notices expire after INFO_EXPIRY_MS, but not while the pointer is over the notice
// area or the focus is in it (their timers start again when it leaves). The stack scrolls when it is taller than the
// window; "Dismiss all" removes every text notice when there are two or more. A click on a notice gives the typing
// focus back to the terminal like any other button (T-UX-01).
import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from "react";
import { expires as expiring, expiryMs, type Notice, type NoticeLevel } from "../state/notices";

/** What a screen reader hears before the text (the look carries it for the eye). */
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

export function Notices({
  notices,
  onDismiss,
  onDismissAll,
  children,
}: {
  notices: readonly Notice[];
  onDismiss(id: number): void;
  /** "Dismiss all" (shown with two or more text notices). */
  onDismissAll?(): void;
  /** More notices after the text ones (the decision notices, T-M7-05). */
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
  const errors = notices.filter((n) => n.level === "error");
  const others = notices.filter((n) => n.level !== "error");
  const row = (n: Notice) => <NoticeRow key={n.id} notice={n} held={held} onDismiss={onDismiss} />;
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
        <button
          type="button"
          className="notices__dismiss-all"
          aria-label={`Dismiss all ${notices.length} notices`}
          onClick={onDismissAll}
        >
          Dismiss all
        </button>
      )}
      {/* Only while there is one: an alert is announced when it appears (and an empty one would be a stray
          alert in the page). */}
      {errors.length > 0 && (
        <div className="notices__group" role="alert">
          {errors.map(row)}
        </div>
      )}
      <div className="notices__group" role="status" aria-live="polite">
        {others.map(row)}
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
  const expires = expiring(n.level) && !held;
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
      <button
        type="button"
        className="notice__dismiss"
        aria-label="Dismiss notice"
        onClick={() => onDismiss(n.id)}
      >
        ×
      </button>
      {/* The countdown (TASK-000085): a bar that runs out with the notice's time; held, it is full and still (the
          time starts again when the pointer and the focus leave). */}
      {expiring(n.level) && (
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
