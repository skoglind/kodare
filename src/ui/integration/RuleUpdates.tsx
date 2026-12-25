// A file nobody changed is written on the click, against the text its diff showed. One that may
// hold the user's text is updated by Claude Code from an instruction.
import { useCallback, useEffect, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { Baseline, RenderedPrompt, RootKind, RuleUpdate, WriteOutcome } from "../../ipc/types";
import { visible } from "../../text/visible";
import { Button } from "../common/Button";
import { useStatusNote } from "../settings/statusNote";
import { StatusLine } from "../settings/StatusLine";
import { BlockPreview } from "./BlockPreview";
import type { InitServices } from "./IntegrationSection";
import { UpdateInstruction } from "./UpdateInstruction";

export interface RuleFileServices {
  updates(projectId: string): Promise<RuleUpdate[]>;
  /** Null when it is gone. */
  read(
    projectId: string,
    path: string,
    root: RootKind,
  ): Promise<{ text: string; baseline: Baseline } | null>;
  /** A file changed meanwhile is a conflict. */
  write(
    projectId: string,
    path: string,
    root: RootKind,
    text: string,
    baseline: Baseline,
  ): Promise<WriteOutcome>;
  render(projectId: string, path: string): Promise<RenderedPrompt>;
}

/**
 * Read again when `check` changes; none when they cannot be read (the AI workspace step says why).
 */
export function useRuleUpdates(
  services: RuleFileServices | undefined,
  projectId: string,
  check: number,
) {
  const [list, setList] = useState<RuleUpdate[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!services) return;
    let alive = true;
    services.updates(projectId).then(
      (l) => alive && setList(l),
      () => alive && setList([]),
    );
    return () => {
      alive = false;
    };
  }, [services, projectId, check, tick]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { list, reload };
}

export function RuleUpdates({
  projectId,
  services,
  list,
  reload,
  init,
  blocked = false,
}: {
  projectId: string;
  services: RuleFileServices;
  list: readonly RuleUpdate[];
  reload(): void;
  /** Without it a file changed by hand has no action. */
  init?: InitServices;
  blocked?: boolean;
}) {
  const [preview, setPreview] = useState<{
    update: RuleUpdate;
    before: string;
    baseline: Baseline;
  } | null>(null);
  const [instruction, setInstruction] = useState<{ name: string; prompt: RenderedPrompt } | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useStatusNote();
  const fail = (e: unknown) => setNote({ error: true, text: toIpcError(e).message });
  const changedOnDisk = (path: string) =>
    setNote({ error: true, text: `${path} changed on disk; nothing was written.` });
  const review = (update: RuleUpdate) => {
    const { path } = update;
    setNote(null);
    setBusy(true);
    const shown = update.edited
      ? services.render(projectId, path).then((prompt) => setInstruction({ name: path, prompt }))
      : services.read(projectId, path, update.root).then((file) => {
          if (file === null) return reload();
          // Unchanged was said of the bytes the list was made from: these are others.
          if (file.baseline.sha256 !== update.sha256) {
            changedOnDisk(path);
            return reload();
          }
          setPreview({ update, before: file.text, baseline: file.baseline });
        });
    shown
      .catch((e: unknown) => {
        fail(e);
        reload(); // it may have no update any more
      })
      .finally(() => setBusy(false));
  };
  const write = (update: RuleUpdate, baseline: Baseline) => {
    setBusy(true);
    services
      .write(projectId, update.path, update.root, update.content, baseline)
      .then((out) => {
        // Its line goes: the list is read again.
        if (out.kind === "saved") setNote({ error: false, text: `${update.path} updated.` });
        else changedOnDisk(update.path);
        reload();
      }, fail)
      .finally(() => setBusy(false));
  };
  return (
    <>
      {list.map((u) => (
        <div key={u.path} className="settings__section-state">
          <span className="settings__note">
            {visible(u.path)}
            {u.edited && " · changed by hand"}
          </span>
          {(!u.edited || init) && (
            <Button busy={busy} disabled={blocked} onClick={() => review(u)}>
              Update…
            </Button>
          )}
        </div>
      ))}
      {note && <StatusLine note={note} />}
      {preview && (
        <BlockPreview
          title={`Update ${preview.update.path}`}
          intro="A backup of the file is kept."
          before={preview.before}
          after={preview.update.content}
          confirmLabel="Update"
          onConfirm={() => {
            setPreview(null);
            write(preview.update, preview.baseline);
          }}
          onCancel={() => setPreview(null)}
        />
      )}
      {instruction && init && (
        <UpdateInstruction
          projectId={projectId}
          init={init}
          instruction={instruction.prompt}
          name={instruction.name}
          onClose={() => setInstruction(null)}
          onDone={(said) => {
            setInstruction(null);
            setNote({ error: false, text: said });
          }}
        />
      )}
    </>
  );
}
