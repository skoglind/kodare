// Settings › This project › Search (H9, D-137): whether search and Ctrl+P include the files Git ignores — kept in the
// project's own `.kodare/settings.json` (`search.includeIgnored`), off by default. Saved as it changes, against the
// file as last read (a file changed on disk meanwhile is refused and said so, as the other project settings).
import { useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import { Check, Sub } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";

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
  const [status, setStatus] = useState<{ error: boolean; text: string } | null>(null);
  const save = (value: boolean) => {
    setStatus({ error: false, text: "Saving…" });
    services
      .write(
        projectId,
        [{ key: "search.includeIgnored", value }],
        services.store.getState().byProject[projectId]?.version ?? null,
      )
      .then(
        () => setStatus({ error: false, text: "Saved in the project." }),
        (e: unknown) => {
          const err = toIpcError(e);
          setStatus({
            error: true,
            text:
              err.kind === "Changed"
                ? `${err.message}. The view now shows the file as it is; change the value again.`
                : `Could not save search.includeIgnored: ${err.message}`,
          });
        },
      );
  };
  return (
    <Sub id="settings-project-search" title="Search">
      <Check
        label="Include Git-ignored files"
        hint="in search and Ctrl+P (off: files .gitignore excludes are skipped)"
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
    </Sub>
  );
}
