// Kodare's section of KODARE.md in Settings (TASK-000069, J8, AC-M8-03; DEC-000040 `kodare_md`): what the file holds
// for it, and the way to add or update it — written at once, against the version read and with its backup. A section
// changed by hand, or written by a newer Kodare, is replaced only after a preview of the change is confirmed; broken or
// doubled markers are explained, never fixed by Kodare. The rest of the file is edited in Documents.
import { useState } from "react";
import { useStore } from "zustand";
import type { BlockState } from "../../ipc/types";
import type { KodareMdDrafts } from "../../state/kodareMdDrafts";
import { BlockPreview } from "./BlockPreview";
import { visible } from "../../widgets/git/visible";
import { KODARE_MD_VERSION } from "./kodareMd";
import { useStatusNote } from "../settings/statusNote";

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

export function KodareSection({
  projectId,
  drafts,
}: {
  projectId: string;
  drafts: KodareMdDrafts;
}) {
  const state = useStore(drafts, (s) => s.byProject[projectId]);
  const [preview, setPreview] = useState<{ before: string; after: string } | null>(null);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  if (state?.kind !== "loaded" || state.section === null) return null;
  const { section, busy } = state;
  if ("error" in section)
    return (
      <p className="settings__status settings__status--error" role="alert">
        Could not check Kodare&apos;s section: {visible(section.error)}
      </p>
    );
  const kind = section.plan.state.kind;
  const confirmedKind = kind === "userModified" || kind === "newer";
  // A new KODARE.md takes the section at once; any change to existing text is shown first (AC-M8-06).
  const empty = state.baseline === null && state.draft === "";
  /** Puts the section into the text and writes the file at once; a refused write is said. */
  const apply = async (confirmed: boolean) => {
    const d = drafts.getState();
    if (!(await d.applySection(projectId, confirmed))) return;
    if (await d.save(projectId)) return setNote({ error: false, text: "KODARE.md saved." });
    const now = drafts.getState().byProject[projectId];
    if (now?.kind !== "loaded") return;
    setNote({ error: true, text: now.note?.text ?? "KODARE.md was not written." });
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
        ? "Add Kodare's section"
        : "Add Kodare's section…"
      : kind === "updateAvailable"
        ? "Update Kodare's section…"
        : confirmedKind
          ? "Review the update…"
          : null;
  return (
    <div className="settings__section-state">
      <span role="status">{visible(sectionLabel(section.plan.state))}</span>
      {action && (
        <button type="button" disabled={busy} onClick={() => void start()}>
          {action}
        </button>
      )}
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
    </div>
  );
}
