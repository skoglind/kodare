// The notice strip (TASK-000085, DEC-000038): at the top of the window across its whole width, for what is rare and
// important — warnings and errors, the shown project's questions (set it up, trust it, drafts from an earlier session)
// and how the last run ended. It pushes the panels down and covers nothing; it is not there while it holds nothing,
// and it scrolls when it is taller than its bound. The everyday notices — short info, a new version, the decision
// notices — are the toast area's at the bottom right (Notices; the user, 2026-12-02). Questions that answer a click
// are modal (DialogCard `modal`); gates that are an area's content stay in that area.
//
// The shown project's questions are rendered by its ProjectView and put here through a portal (`InStrip`), so they
// keep their own state and services; outside the app (a component test) they render in place.
import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { Notice } from "../state/notices";
import { NoticeRow } from "./Notices";

/** Where the shown project's questions go: the strip's project slot (null until it is mounted, or outside the app). */
export const StripSlot = createContext<HTMLElement | null>(null);

/** Renders `children` in the notice strip's project slot (in place without one). */
export function InStrip({ children }: { children: ReactNode }) {
  const slot = useContext(StripSlot);
  return slot ? createPortal(children, slot) : <>{children}</>;
}

export function NoticeStrip({
  notices,
  onDismiss,
  projectSlot,
  children,
}: {
  /** The warnings and errors (info notices are the toast's). */
  notices: readonly Notice[];
  onDismiss(id: number): void;
  /** Receives the project slot's element (InStrip renders into it). */
  projectSlot(el: HTMLElement | null): void;
  /** The app's cards after the warnings: how the last run ended. */
  children?: ReactNode;
}) {
  const errors = notices.filter((n) => n.level === "error");
  const others = notices.filter((n) => n.level !== "error");
  // Warnings and errors never expire: nothing holds them.
  const row = (n: Notice) => <NoticeRow key={n.id} notice={n} held onDismiss={onDismiss} />;
  return (
    <div className="notice-strip selectable" role="region" aria-label="Notices">
      {notices.length >= 2 && (
        <button
          type="button"
          className="notices__dismiss-all"
          aria-label={`Dismiss all ${notices.length} notices`}
          onClick={() => {
            for (const n of notices) onDismiss(n.id);
          }}
        >
          Dismiss all
        </button>
      )}
      {/* Only while there is one: an alert is announced when it appears. */}
      {errors.length > 0 && (
        <div className="notice-strip__group" role="alert">
          {errors.map(row)}
        </div>
      )}
      <div ref={projectSlot} className="notice-strip__group notice-strip__project" />
      <div className="notice-strip__group" role="status" aria-live="polite">
        {others.map(row)}
        {children}
      </div>
    </div>
  );
}
