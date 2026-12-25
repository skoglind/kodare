// The patterns describe the repository, so they go in the shareable `.kodare/config.json`; a list
// `.kodare/settings.json` sets stays there and wins. An emptied field removes the key from the file
// that holds it.
import { useStore } from "zustand";
import {
  createProjectAutosave,
  Field,
  lines,
  type OnState,
  type SaveState,
  withState,
} from "./fields";
import type { ProjectSettingsServices } from "./ProjectSettings";

/** Where the save's outcome is said. */
const PROJECT_EXCLUDE_AT = "project:explorer.exclude";

export function ProjectExcludeSettings({
  projectId,
  services,
  onState,
}: {
  projectId: string;
  services: ProjectSettingsServices;
  onState: OnState;
}) {
  const shared = useStore(services.store, (s) => s.byProject[projectId]?.shared ?? null);
  if (!shared) return null;
  // An older backend sends no list: nothing set.
  const own = shared.exclude ?? [];
  const write = createProjectAutosave(services, projectId);
  const save = (text: string): Promise<SaveState> => {
    const patterns = lines(text);
    return withState(onState, PROJECT_EXCLUDE_AT, () =>
      write("explorer.exclude", patterns.length > 0 ? patterns : null),
    );
  };
  return (
    <Field
      label="Excluded files"
      hint="One glob per line, such as *.log"
      multiline
      at={PROJECT_EXCLUDE_AT}
      value={own.join("\n")}
      onSave={save}
    />
  );
}
