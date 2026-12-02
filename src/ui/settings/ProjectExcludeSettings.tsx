// Settings › This project › Files and search (T-INV-76, SET-07, D-198, DEC-000040 `files_search`): the project's own
// `explorer.exclude` patterns, which extend the global list. They describe the repository, so they are shareable: a project that sets them nowhere
// gets them in `.kodare/config.json` (committed with the project); a list `.kodare/settings.json` sets stays there and
// wins over config.json's (Q2, D-147). Saved when the field is left, against the files as last read; an emptied field
// removes the key from the file that holds it.
import { useStore } from "zustand";
import { visible } from "../../widgets/git/visible";
import { failedMessage, Field, lines, type OnState, type SaveState } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { sourceText } from "./SharedConfigSection";

/** Where the save's outcome is said (SET-03): apart from the Global tab's `explorer.exclude`. */
export const PROJECT_EXCLUDE_AT = "project:explorer.exclude";

export function ProjectExcludeSettings({
  projectId,
  services,
  global,
  onState,
}: {
  projectId: string;
  services: ProjectSettingsServices;
  /** The global patterns, which apply too (shown, not edited here). */
  global: readonly string[];
  onState: OnState;
}) {
  const shared = useStore(services.store, (s) => s.byProject[projectId]?.shared ?? null);
  if (!shared) return null;
  // An older backend sends no list (an IPC sample predating SET-07): nothing set.
  const own = shared.exclude ?? [];
  const save = async (text: string): Promise<SaveState> => {
    const patterns = lines(text);
    onState({ kind: "saving" }, PROJECT_EXCLUDE_AT);
    let state: SaveState;
    try {
      await services.write(
        projectId,
        [{ key: "explorer.exclude", value: patterns.length > 0 ? patterns : null }],
        services.store.getState().byProject[projectId]?.version ?? null,
      );
      state = { kind: "saved" };
    } catch (e) {
      state = { kind: "failed", message: failedMessage(e) };
    }
    onState(state, PROJECT_EXCLUDE_AT);
    return state;
  };
  return (
    <>
      <Field
        label="Excluded patterns in this project"
        hint="One glob per line, added to the global ones"
        more={
          "Excluded from the Files tab, search and Ctrl+P like the global patterns, in addition to them. Shared " +
          "with the project in .kodare/config.json unless this machine sets its own in .kodare/settings.json."
        }
        multiline
        at={PROJECT_EXCLUDE_AT}
        value={own.join("\n")}
        onSave={save}
      />
      <p className="settings__note">
        Now: {sourceText(shared.sources["explorer.exclude"])}. Global (Global › Explorer):{" "}
        {global.length > 0 ? <code>{visible(global.join(", "))}</code> : "none"}.
      </p>
    </>
  );
}
