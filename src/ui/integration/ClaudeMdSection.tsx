// The project's CLAUDE.md block in Settings (TASK-000070, REQ-INT-04 / -05, AC-M8-05 / -06): its state, and adding or
// updating it. A missing CLAUDE.md is created holding only the block; any change to an existing file is shown as a
// diff first and written only after the user confirms, through the documents' save (the version read as baseline, a
// backup of the file before). A block changed by hand or by a newer Kodare needs the same confirmation; broken or
// doubled markers are explained, never fixed by Kodare.
import { useCallback, useEffect, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { Baseline, BlockPlan, BlockState, WriteOutcome } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { BlockPreview } from "./BlockPreview";
import { CLAUDE_MD_VERSION } from "./claudeMd";
import { useStatusNote } from "../settings/statusNote";

/** A file with a managed block, as the section reads, plans and writes it. */
export interface ManagedFileServices {
  /** The file's text and baseline; null when it does not exist. */
  read(projectId: string): Promise<{ text: string; baseline: Baseline } | null>;
  /** Writes against `baseline` (null: created, must not exist yet). */
  write(projectId: string, text: string, baseline: Baseline | null): Promise<WriteOutcome>;
  /** `managed_block_plan` with the block rendered for the project. */
  plan(projectId: string, text: string, confirmed: boolean): Promise<BlockPlan>;
}

type Loaded = { text: string | null; baseline: Baseline | null; plan: BlockPlan };
type View =
  { kind: "loading" } | { kind: "error"; message: string } | ({ kind: "loaded" } & Loaded);

export function blockLabel(state: BlockState, exists: boolean): string {
  switch (state.kind) {
    case "notInstalled":
      return exists ? "CLAUDE.md has no Kodare block." : "The project has no CLAUDE.md.";
    case "upToDate":
      return `Kodare's block in CLAUDE.md is up to date (v${CLAUDE_MD_VERSION}).`;
    case "updateAvailable":
      return state.installed < CLAUDE_MD_VERSION
        ? `An update of Kodare's block is available (v${state.installed} → v${CLAUDE_MD_VERSION}).`
        : "Kodare's block names another AI workspace than the project uses now.";
    case "userModified":
      return "Kodare's block in CLAUDE.md was changed by hand.";
    case "newer":
      return `Kodare's block was written by a newer Kodare (v${state.installed}).`;
    case "malformed":
      return `Kodare's block markers in CLAUDE.md are broken (${state.reason}); fix them by hand.`;
    case "duplicate":
      return "Kodare's block is in CLAUDE.md twice; remove one by hand.";
  }
}

export function ClaudeMdSection({
  projectId,
  services,
}: {
  projectId: string;
  services: ManagedFileServices;
}) {
  const [view, setView] = useState<View>({ kind: "loading" });
  const [preview, setPreview] = useState<{ after: string } | null>(null);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const file = await services.read(projectId);
      const plan = await services.plan(projectId, file?.text ?? "", false);
      setView({ kind: "loaded", text: file?.text ?? null, baseline: file?.baseline ?? null, plan });
    } catch (e) {
      setView({ kind: "error", message: toIpcError(e).message });
    }
  }, [projectId, services]);
  useEffect(() => {
    void load();
  }, [load]);

  if (view.kind === "loading") return <p className="settings__note">…</p>;
  if (view.kind === "error")
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not read CLAUDE.md: {visible(view.message)}
      </p>
    );
  const exists = view.text !== null;
  const kind = view.plan.state.kind;

  const write = async (next: string) => {
    setBusy(true);
    setNote(null);
    try {
      const outcome = await services.write(projectId, next, view.baseline);
      setNote(
        outcome.kind === "saved"
          ? { error: false, text: exists ? "CLAUDE.md saved." : "CLAUDE.md created." }
          : {
              error: true,
              text: "CLAUDE.md changed on disk since it was read; nothing was written. Look again.",
            },
      );
    } catch (e) {
      setNote({ error: true, text: `Could not write CLAUDE.md: ${toIpcError(e).message}` });
    } finally {
      setBusy(false);
      await load();
    }
  };
  /** Shows the change (a confirmed plan for a hand-edited or newer block); a new file is created at once. */
  const start = async () => {
    setNote(null);
    try {
      const plan = await services.plan(
        projectId,
        view.text ?? "",
        kind === "userModified" || kind === "newer",
      );
      if (plan.next === null)
        return setNote({ error: true, text: plan.refused ?? "Not possible." });
      if (!exists) return void write(plan.next);
      setPreview({ after: plan.next });
    } catch (e) {
      setNote({ error: true, text: toIpcError(e).message });
    }
  };
  const action =
    kind === "notInstalled"
      ? exists
        ? "Add Kodare's block…"
        : "Create CLAUDE.md with Kodare's block"
      : kind === "updateAvailable"
        ? "Update Kodare's block…"
        : kind === "userModified" || kind === "newer"
          ? "Review the update…"
          : null;
  return (
    <div className="settings__section-state">
      <span role="status">{visible(blockLabel(view.plan.state, exists))}</span>
      {action && (
        <button type="button" disabled={busy} onClick={() => void start()}>
          {action}
        </button>
      )}
      <button type="button" disabled={busy} onClick={() => void load()}>
        Look again
      </button>
      {note && (
        <span
          className={`settings__status${note.error ? " settings__status--error" : ""}`}
          role={note.error ? "alert" : "status"}
        >
          {visible(note.text)}
        </span>
      )}
      {preview && (
        <BlockPreview
          title="Change CLAUDE.md"
          intro={
            kind === "userModified" || kind === "newer"
              ? "Kodare's block replaces the one in CLAUDE.md, including the changes made in it; the rest of the file stays as it is. A backup of the file is kept."
              : "Only Kodare's block changes; the rest of the file stays as it is. A backup of the file is kept."
          }
          before={view.text ?? ""}
          after={preview.after}
          confirmLabel="Write CLAUDE.md"
          onConfirm={() => {
            const next = preview.after;
            setPreview(null);
            void write(next);
          }}
          onCancel={() => setPreview(null)}
        />
      )}
    </div>
  );
}
