import type { ReactNode } from "react";
import type { Notice } from "../state/projectStore";

export function Notices({
  notices,
  onDismiss,
  children,
}: {
  notices: Notice[];
  onDismiss(id: number): void;
  /** More notices after the text ones (the decision notices, T-M7-05). */
  children?: ReactNode;
}) {
  return (
    <div className="notices" role="status" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className="notice">
          <span className="notice__text">{n.text}</span>
          <button
            type="button"
            className="notice__dismiss"
            aria-label="Dismiss notice"
            onClick={() => onDismiss(n.id)}
          >
            ×
          </button>
        </div>
      ))}
      {children}
    </div>
  );
}
