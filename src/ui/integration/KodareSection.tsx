// KODARE.md, a step of Settings › This project › Kodare in this project (TASK-000069, TASK-000111, J8, AC-M8-03;
// DEC-000040 `kodare_md`): what the file holds for Kodare, and the way to add or update its section — written at once,
// against the version read and with its backup. A section changed by hand, or written by a newer Kodare, is replaced
// only after a preview of the change is confirmed; broken or doubled markers are explained, never fixed by Kodare. The
// rest of the file is edited in Documents ("Open in Documents").
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { BlockState } from "../../ipc/types";
import type { KodareMdDrafts } from "../../state/kodareMdDrafts";
import { visible } from "../../widgets/git/visible";
import { DialogButton } from "../common/DialogCard";
import { Step } from "../settings/Step";
import { useStatusNote } from "../settings/statusNote";
import { BlockPreview } from "./BlockPreview";
import { fileText, needsAttention, type FilePart } from "./integration";
import { KODARE_MD_VERSION } from "./kodareMd";

/** What the section's state is called in Settings. */
export function sectionLabel(state: BlockState): string {
  switch (state.kind) {
    case "notInstalled":
      return "Kodare's section is not in KODARE.md.";
    case "upToDate":
      return `Kodare's section is up to date (v${KODARE_MD_VERSION}).`;
    case "updateAvailable":
      return state.installed < KODARE_MD_VERSION
        ? `An update of Kodare's section is available (v${state.installed} → v${KODARE_MD_VERSION}).`
        : "Kodare's section differs from what Kodare writes for this project now (the AI workspace changed).";
    case "userModified":
      return "Kodare's section was changed by hand.";
    case "newer":
      return `Kodare's section was written by a newer Kodare (v${state.installed}; this one writes v${KODARE_MD_VERSION}).`;
    case "malformed":
      return `Kodare's section markers are broken (${state.reason}); fix them by hand.`;
    case "duplicate":
      return "Kodare's section is in KODARE.md twice; remove one by hand.";
  }
}

/**
 * The step "KODARE.md": the file's name and its section's state on the step's line; below it the one action that
 * applies (create, add, update or review the update) with its preview, and "Open in Documents" for the rest of the
 * text. Read when shown; `check` changing reads it again (the card's Check again). `blocked`: the AI workspace is not
 * ready (the section names its folders).
 */
export function KodareMdStep({
  n,
  projectId,
  drafts,
  open,
  name = "KODARE.md",
  blocked = false,
  check = 0,
}: {
  n: number;
  projectId: string;
  drafts: KodareMdDrafts;
  /** Opens the project's KODARE.md in Documents; without it there is no Open. */
  open?(projectId: string): Promise<void>;
  /** Where the file is (`.kodare/KODARE.md` in the Kodare layout). */
  name?: string;
  blocked?: boolean;
  check?: number;
}) {
  const state = useStore(drafts, (s) => s.byProject[projectId]);
  const [preview, setPreview] = useState<{ before: string; after: string } | null>(null);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  useEffect(() => {
    // The card's Check again reads the file as it is; the first look keeps an edited draft (D-107).
    drafts.getState().load(projectId, check > 0);
  }, [drafts, projectId, check]);
  const id = "settings-kodare-md";
  const title = "KODARE.md";
  const reading = <Step n={n} id={id} title={title} state="…" done={false} />;
  if (!state || state.kind === "loading") return reading;
  if (state.kind === "error")
    return (
      <Step
        n={n}
        id={id}
        title={title}
        state={visible(fileText(name, { kind: "error", message: state.message }))}
        done={false}
      />
    );
  const { section, busy } = state;
  if (section === null) return reading;
  if ("error" in section)
    return (
      <Step n={n} id={id} title={title} state="Kodare's section cannot be checked" done={false}>
        <p className="settings__status settings__status--error" role="alert">
          Could not check Kodare&apos;s section: {visible(section.error)}
        </p>
      </Step>
    );
  const kind = section.plan.state.kind;
  const confirmedKind = kind === "userModified" || kind === "newer";
  const missing = state.baseline === null;
  // A new KODARE.md takes the section at once; any change to existing text is shown first (AC-M8-06).
  const empty = missing && state.draft === "";
  /** Puts the section into the text and writes the file at once; a refused write is said. */
  const apply = async (confirmed: boolean) => {
    const d = drafts.getState();
    if (!(await d.applySection(projectId, confirmed))) return;
    if (await d.save(projectId))
      return setNote({ error: false, text: missing ? `${name} created.` : `${name} saved.` });
    const now = drafts.getState().byProject[projectId];
    if (now?.kind !== "loaded") return;
    setNote({ error: true, text: now.note?.text ?? `${name} was not written.` });
    // Not left as an unsaved text (there is no editor to show it): the file's text as read.
    d.edit(projectId, now.saved);
  };
  const start = async () => {
    setNote(null);
    if (empty) return void apply(false);
    try {
      const after = await drafts.getState().sectionPreview(projectId);
      const now = drafts.getState().byProject[projectId];
      if (after === null || now?.kind !== "loaded") return;
      setPreview({ before: now.draft, after });
    } catch (e) {
      setNote({ error: true, text: e instanceof Error ? e.message : String(e) });
    }
  };
  const action =
    kind === "notInstalled"
      ? empty
        ? "Create KODARE.md"
        : "Add Kodare's section…"
      : kind === "updateAvailable"
        ? "Update Kodare's section…"
        : confirmedKind
          ? "Review the update…"
          : null;
  // Said below the line where the short state does not tell what happens or what to do.
  const explain =
    kind === "notInstalled"
      ? empty
        ? "Kodare creates it holding only its section: the working method for Claude Code."
        : "Kodare adds its section at the top; you see the change before it is written."
      : kind === "upToDate"
        ? null
        : sectionLabel(section.plan.state);
  const part: FilePart = { kind: "block", exists: !missing, state: section.plan.state };
  const done = !needsAttention(part);
  return (
    <Step n={n} id={id} title={title} state={visible(fileText(name, part))} done={done}>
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
      {open && !missing && (
        <div className="settings__actions">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setNote(null);
              open(projectId).catch((e: unknown) =>
                setNote({
                  error: true,
                  text: `Could not open ${name}: ${toIpcError(e).message}`,
                }),
              );
            }}
          >
            Open in Documents
          </button>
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
          title="Change Kodare's section in KODARE.md"
          intro={`${
            kind === "newer"
              ? "A newer Kodare wrote this section; this version's section replaces it."
              : confirmedKind
                ? "Your changes inside Kodare's section are replaced by Kodare's text."
                : "Only Kodare's section changes."
          } The rest of the file stays as it is. The file is written at once (with a backup).`}
          before={preview.before}
          after={preview.after}
          confirmLabel="Change the file"
          onConfirm={() => {
            setPreview(null);
            void apply(confirmedKind);
          }}
          onCancel={() => setPreview(null)}
        />
      )}
    </Step>
  );
}
