// The backend refuses every change to these files through Kodare's file commands.

import { Button } from "../common/Button";

const PROTOCOL_FILE_NOTE = "Read-only decision file";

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
      <Button className="documents__notice-action" onClick={() => openDecision(decision)}>
        Open {decision}
      </Button>
    </p>
  );
}
