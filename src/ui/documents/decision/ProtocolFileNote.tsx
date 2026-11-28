// The note over a decision protocol file opened as a document (T-M6-08, F-M6-03): the backend reads it as read-only
// with its decision ID (`FileContent.decision`) and refuses every change through Kodare's file commands. The file is
// the protocol's record; the decision view is where it is read and answered.

export const PROTOCOL_FILE_NOTE =
  "Read-only: decision files are written only by Claude Code and Kodare's decision view; they are never changed.";

export function ProtocolFileNote({
  decision,
  openDecision,
}: {
  decision: string;
  openDecision(id: string): void;
}) {
  return (
    <p className="documents__notice" role="note">
      {PROTOCOL_FILE_NOTE}
      <button
        type="button"
        className="documents__notice-action"
        onClick={() => openDecision(decision)}
      >
        Open {decision} in the decision view
      </button>
    </p>
  );
}
