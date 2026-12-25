import type { ReactNode } from "react";
import { visible } from "../../text/visible";
import { Button } from "../common/Button";
import { Step } from "../settings/Step";
import { StatusLine } from "../settings/StatusLine";
import { BlockPreview } from "./BlockPreview";

export function ManagedBlockStep({
  n,
  id,
  title,
  line,
  done,
  explain = null,
  action = null,
  busy = false,
  blocked = false,
  onAction,
  note = null,
  preview = null,
  children,
}: {
  n: number;
  id: string;
  title: string;
  line: string;
  done: boolean;
  /** Said below the line where it does not tell why. */
  explain?: string | null;
  /** Null: none applies. */
  action?: string | null;
  busy?: boolean;
  /** The AI workspace is not ready (the block names its folders). */
  blocked?: boolean;
  onAction?(): void;
  note?: { error: boolean; text: string } | null;
  preview?: React.ComponentProps<typeof BlockPreview> | null;
  children?: ReactNode;
}) {
  return (
    <Step n={n} id={id} title={title} state={visible(line)} done={done}>
      {(explain || action) && (
        <div className="settings__section-state">
          {explain && <span className="settings__note">{visible(explain)}</span>}
          {action && (
            <Button busy={busy} disabled={blocked} onClick={onAction}>
              {action}
            </Button>
          )}
          {action && blocked && <span className="settings__note">After step 1</span>}
        </div>
      )}
      {children}
      {note && <StatusLine note={note} />}
      {preview && <BlockPreview {...preview} />}
    </Step>
  );
}
