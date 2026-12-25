// The chosen backup becomes the tab's unsaved changes: Save writes it.
import { useEffect, useId, useState } from "react";
import { Button } from "../common/Button";
import type { Ipc } from "../../ipc/commands";
import { toIpcError } from "../../ipc/errors";
import type { BackupInfo, RootKind } from "../../ipc/types";
import { fileSize } from "../../text/fileSize";
import { DialogCard } from "../common/DialogCard";
import { useAction } from "../useAction";
import { stampText } from "../../text/stamp";
import { ErrorLine, Loading } from "../common/loadStates";

type Listing =
  | { status: "loading" }
  | { status: "loaded"; list: BackupInfo[] }
  | { status: "error"; message: string };

export function RestoreBackupDialog({
  projectId,
  path,
  root = "project",
  title,
  dirty = false,
  ipc,
  onRestore,
  onClose,
}: {
  projectId: string;
  path: string;
  /** A file of the AI workspace outside the project has its own backups. */
  root?: RootKind;
  title: string;
  dirty?: boolean;
  ipc: Pick<Ipc, "fsBackups" | "fsBackupRead">;
  onRestore(text: string): void;
  onClose(): void;
}) {
  const group = useId();
  const [listing, setListing] = useState<Listing>({ status: "loading" });
  const [chosen, setChosen] = useState<string | null>(null);
  const { busy, error: failed, run } = useAction();
  useEffect(() => {
    let live = true;
    ipc.fsBackups(projectId, path, root).then(
      (list) => {
        if (!live) return;
        setListing({ status: "loaded", list });
        setChosen(list[0]?.name ?? null);
      },
      (e: unknown) => live && setListing({ status: "error", message: toIpcError(e).message }),
    );
    return () => {
      live = false;
    };
  }, [ipc, projectId, path, root]);

  const restore = () => {
    if (!chosen) return;
    run(
      () => ipc.fsBackupRead(projectId, path, chosen, root),
      (text) => {
        onRestore(text);
        onClose();
      },
    );
  };

  const list = listing.status === "loaded" ? listing.list : [];
  return (
    <DialogCard
      modal
      role="dialog"
      title={`Restore a backup of ${title}`}
      onEscape={onClose}
      error={failed && `Could not read the backup: ${failed}`}
      actions={
        <>
          <Button
            kind={dirty ? "danger" : "primary"}
            busy={busy}
            disabled={!chosen}
            onClick={restore}
          >
            {dirty ? "Replace unsaved changes" : "Restore"}
          </Button>
          <Button autoFocus onClick={onClose}>
            Cancel
          </Button>
        </>
      }
    >
      {listing.status === "loading" && <Loading className="dialog__note" />}
      {listing.status === "error" && (
        <ErrorLine>Could not list the backups: {listing.message}</ErrorLine>
      )}
      {listing.status === "loaded" && list.length === 0 && (
        <p>No backups. They are made at each save and kept until the computer restarts.</p>
      )}
      {list.length > 0 && (
        <>
          {dirty ? (
            <ErrorLine>
              The version replaces your unsaved changes; Undo cannot bring them back.
            </ErrorLine>
          ) : (
            <p>The version opens as unsaved changes.</p>
          )}
          <p className="dialog__note">
            Backups are made at each save and kept until the computer restarts.
          </p>
          <div className="dialog__list" role="radiogroup" aria-label="Backups">
            {list.map((b) => (
              <label key={b.name} className="dialog__choice">
                <input
                  type="radio"
                  name={`${group}-backup`}
                  checked={chosen === b.name}
                  onChange={() => setChosen(b.name)}
                />
                {stampText(b.timeMs)} · {fileSize(b.size)}
              </label>
            ))}
          </div>
        </>
      )}
    </DialogCard>
  );
}
