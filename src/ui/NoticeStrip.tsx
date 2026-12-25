import { createContext, useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button } from "./common/Button";
import type { Notice } from "../state/notices";
import { NoticeRow } from "./Notices";

export const StripSlot = createContext<HTMLElement | null>(null);

/** Nothing until the strip is there. */
export function InStrip({ children }: { children: ReactNode }) {
  const slot = useContext(StripSlot);
  return slot && createPortal(children, slot);
}

export function NoticeStrip({
  notices,
  onDismiss,
  projectSlot,
  children,
}: {
  notices: readonly Notice[];
  onDismiss(id: number): void;
  projectSlot(el: HTMLElement | null): void;
  children?: ReactNode;
}) {
  const errors = notices.filter((n) => n.level === "error");
  const others = notices.filter((n) => n.level !== "error");
  const row = (n: Notice) => <NoticeRow key={n.id} notice={n} held onDismiss={onDismiss} />;
  return (
    <div className="notice-strip selectable" role="region" aria-label="Notices">
      {notices.length >= 2 && (
        <Button
          className="notices__dismiss-all"
          aria-label={`Dismiss all ${notices.length} notices`}
          onClick={() => {
            for (const n of notices) onDismiss(n.id);
          }}
        >
          Dismiss all
        </Button>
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
