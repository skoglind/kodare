// The project's CLAUDE.md block, a step of Settings › This project › Kodare in this project (TASK-000070, TASK-000111,
// REQ-INT-04 / -05, AC-M8-05 / -06): its state, and adding or updating it. A missing CLAUDE.md is created holding only
// the block; any change to an existing file is shown as a diff first and written only after the user confirms, through
// the documents' save (the version read as baseline, a backup of the file before). A block changed by hand or by a
// newer Kodare needs the same confirmation; broken or doubled markers are explained, never fixed by Kodare.
import { useCallback, useEffect, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { Baseline, BlockPlan, BlockState, WriteOutcome } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { DialogButton } from "../common/DialogCard";
import { Step } from "../settings/Step";
import { useStatusNote } from "../settings/statusNote";
import { BlockPreview } from "./BlockPreview";
import { CLAUDE_MD_VERSION } from "./claudeMd";
import { fileText, needsAttention } from "./integration";

/** A file with a managed block, as the step reads, plans and writes it. */
export interface ManagedFileServices {
  /** The file's text and baseline; null when it does not exist. */
  read(projectId: string): Promise<{ text: string; baseline: Baseline } | null>;
  /** Writes against `baseline` (null: created, must not exist yet). */
  write(projectId: string, text: string, baseline: Baseline | null): Promise<WriteOutcome>;
  /** `managed_block_plan` with the block rendered for the project. */
  plan(projectId: string, text: string, confirmed: boolean): Promise<BlockPlan>;
}

type View =
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | { kind: "loaded"; text: string | null; baseline: Baseline | null; plan: BlockPlan };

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

/**
 * The step "CLAUDE.md": the file's name and its block's state on the step's line; below it the one action that applies
 * (create, add, update or review the update), its preview and outcome. `blocked`: the AI workspace is not ready (the
 * block names its folders). `check` changing reads the file again (the card's Check again).
 */
export function ClaudeMdStep({
  n,
  projectId,
  services,
  name = "CLAUDE.md",
  blocked = false,
  check = 0,
}: {
  n: number;
  projectId: string;
  services: ManagedFileServices;
  /** Where the file is (`.claude/CLAUDE.md` in the Kodare layout). */
  name?: string;
  blocked?: boolean;
  check?: number;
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
  }, [load, check]);

  const id = "settings-claude-md";
  const title = "CLAUDE.md";
  if (view.kind === "loading") return <Step n={n} id={id} title={title} state="…" done={false} />;
  if (view.kind === "error")
    return (
      <Step
        n={n}
        id={id}
        title={title}
        state={visible(fileText(name, { kind: "error", message: view.message }))}
        done={false}
      />
    );
  const exists = view.text !== null;
  const kind = view.plan.state.kind;
  const confirmed = kind === "userModified" || kind === "newer";

  const write = async (next: string) => {
    setBusy(true);
    setNote(null);
    try {
      const outcome = await services.write(projectId, next, view.baseline);
      setNote(
        outcome.kind === "saved"
          ? { error: false, text: exists ? `${name} saved.` : `${name} created.` }
          : {
              error: true,
              text: `${name} changed on disk since it was read; nothing was written. Check again.`,
            },
      );
    } catch (e) {
      setNote({ error: true, text: `Could not write ${name}: ${toIpcError(e).message}` });
    } finally {
      setBusy(false);
      await load();
    }
  };
  /** Shows the change (a confirmed plan for a hand-edited or newer block); a new file is created at once. */
  const start = async () => {
    setNote(null);
    try {
      const plan = await services.plan(projectId, view.text ?? "", confirmed);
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
        : "Create CLAUDE.md"
      : kind === "updateAvailable"
        ? "Update Kodare's block…"
        : confirmed
          ? "Review the update…"
          : null;
  // Said below the line where the short state does not tell what happens or what to do.
  const explain =
    kind === "notInstalled"
      ? exists
        ? "Kodare adds its block at the end; you see the change before it is written."
        : "Kodare creates it holding only its block."
      : kind === "upToDate"
        ? null
        : blockLabel(view.plan.state, exists);
  const part = { kind: "block", exists, state: view.plan.state } as const;
  return (
    <Step
      n={n}
      id={id}
      title={title}
      state={visible(fileText(name, part))}
      done={!needsAttention(part)}
    >
      {(explain || action) && (
        <div className="settings__section-state">
          {explain && <span className="settings__note">{visible(explain)}</span>}
          {action && (
            <DialogButton
              kind={kind === "notInstalled" ? "accent" : "neutral"}
              disabled={busy || blocked}
              onClick={() => void start()}
            >
              {action}
            </DialogButton>
          )}
          {action && blocked && (
            <span className="settings__note">Once the AI workspace is ready.</span>
          )}
        </div>
      )}
      {note && (
        <p
          className={`settings__status${note.error ? " settings__status--error" : ""}`}
          role={note.error ? "alert" : "status"}
        >
          {visible(note.text)}
        </p>
      )}
      {preview && (
        <BlockPreview
          title={`Change ${name}`}
          intro={
            confirmed
              ? `Kodare's block replaces the one in ${name}, including the changes made in it; the rest of the file stays as it is. A backup of the file is kept.`
              : "Only Kodare's block changes; the rest of the file stays as it is. A backup of the file is kept."
          }
          before={view.text ?? ""}
          after={preview.after}
          confirmLabel={`Write ${name}`}
          onConfirm={() => {
            const next = preview.after;
            setPreview(null);
            void write(next);
          }}
          onCancel={() => setPreview(null)}
        />
      )}
    </Step>
  );
}
