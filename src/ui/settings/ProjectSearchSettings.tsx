// Settings › This project › Files and search (H9, D-137, DEC-000040 `files_search`): whether search and Ctrl+P
// include the files Git ignores — kept in the project's own `.kodare/settings.json` (`search.includeIgnored`), off by default. Saved as it changes, against the
// file as last read (a file changed on disk meanwhile is refused and said so, as the other project settings).
import { useStore } from "zustand";
import { Check, failedMessage } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { useStatusNote } from "./statusNote";

export function ProjectSearchSettings({
  projectId,
  services,
}: {
  projectId: string;
  services: ProjectSettingsServices;
}) {
  const includeIgnored = useStore(
    services.store,
    (s) => s.byProject[projectId]?.settings?.search.includeIgnored ?? false,
  );
  const [status, setStatus] = useStatusNote<{ error: boolean; text: string }>();
  const save = (value: boolean) => {
    // DEC-000051: nothing while it saves; the toast says "Saved.", the line only a failure.
    setStatus(null);
    services
      .write(
        projectId,
        [{ key: "search.includeIgnored", value }],
        services.store.getState().byProject[projectId]?.version ?? null,
      )
      .then(
        () => setStatus({ error: false, text: "Saved." }),
        (e: unknown) => setStatus({ error: true, text: failedMessage(e) }),
      );
  };
  return (
    <>
      <Check
        label="Include Git-ignored files"
        hint="In search and Ctrl+P"
        more="Off: the files .gitignore excludes are skipped."
        value={includeIgnored}
        onSave={save}
      />
      {status && (
        <p
          className={`settings__status${status.error ? " settings__status--error" : ""}`}
          role={status.error ? "alert" : "status"}
        >
          {status.text}
        </p>
      )}
    </>
  );
}
