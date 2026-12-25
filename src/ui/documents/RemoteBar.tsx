import type { ReactNode } from "react";
import { Button } from "../common/Button";
import { ageText, useNow } from "../common/age";
import { stampText } from "../../text/stamp";
import { ErrorLine, Loading } from "../common/loadStates";

export function RemoteBar({
  title,
  reading,
  readAt,
  onRefresh,
}: {
  title: string;
  reading: boolean;
  /** ms since the epoch; null before the first read. */
  readAt: number | null;
  onRefresh(): void;
}) {
  const now = useNow(readAt !== null);
  return (
    <div className="agent-log__bar">
      <span className="agent-log__title">{title}</span>
      <span className="remote-bar__end">
        {readAt !== null && (
          <span className="remote-bar__age" title={`Read at ${stampText(readAt)}`}>
            read {ageText(Math.max(0, now - readAt))}
          </span>
        )}
        <Button aria-busy={reading} onClick={onRefresh}>
          {reading ? "Refreshing…" : "Refresh"}
        </Button>
      </span>
    </div>
  );
}

export function RemoteShell({
  bar,
  error,
  action,
}: {
  bar: ReactNode;
  /** Null while the first read runs. */
  error: ReactNode | null;
  action?: ReactNode;
}) {
  return (
    <div className="agent-log">
      {bar}
      {error === null ? (
        <Loading className="documents__note" />
      ) : action ? (
        <div className="documents__note">
          <ErrorLine>{error}</ErrorLine>
          {action}
        </div>
      ) : (
        <ErrorLine className="documents__note">{error}</ErrorLine>
      )}
    </div>
  );
}
