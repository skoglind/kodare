// The bar of a remote document (a pull request, a Jira issue; T-INV-38, WA-23): its name, when it was read ("read
// 3 min ago", the local time in the tooltip) and Refresh, which says "Refreshing…" (and is busy for assistive
// technology) while a read runs, so a click visibly does something.
import { ageText, useNow } from "../../widgets/WidgetFrame";

export function RemoteBar({
  title,
  reading,
  readAt,
  onRefresh,
}: {
  title: string;
  /** A read is running. */
  reading: boolean;
  /** When the result shown was read (ms since the epoch); null before the first. */
  readAt: number | null;
  onRefresh(): void;
}) {
  const now = useNow(readAt !== null);
  return (
    <div className="agent-log__bar">
      <span className="agent-log__title">{title}</span>
      <span className="remote-bar__end">
        {readAt !== null && (
          <span className="remote-bar__age" title={`Read at ${new Date(readAt).toLocaleString()}`}>
            read {ageText(Math.max(0, now - readAt))}
          </span>
        )}
        <button type="button" aria-busy={reading} onClick={onRefresh}>
          {reading ? "Refreshing…" : "Refresh"}
        </button>
      </span>
    </div>
  );
}
