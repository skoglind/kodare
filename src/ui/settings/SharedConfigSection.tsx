// Settings › This project › Shared with the project (Q2, D-132, D-137, D-147): which of the project's shareable settings
// come from `.kodare/config.json` (committed, shared with everyone who clones the project) and which from this
// machine's `.kodare/settings.json`; the offer to move shareable values from the local file into config.json (never
// moved silently); and, when Git does not see config.json, the change to `.kodare/.gitignore` shown as a preview and
// written only on the user's click. Read order: global < config.json < settings.json.
import { Fragment, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { ProjectSource, ShareableSetting } from "../../ipc/types";
import { SHAREABLE_SETTINGS } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { Sub } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";

/** How each shareable key is named in the list. */
export const SHAREABLE_LABELS: Record<ShareableSetting, string> = {
  "jira.url": "Jira site",
  "jira.projects": "Jira project keys",
  "workspace.widgets": "Widgets and their order",
  "aiWorkspace.directory": "AI workspace folder (inside the project)",
};

/** Where a value comes from, as the list says it. */
export function sourceText(source: ProjectSource | undefined): string {
  return source === "shared"
    ? "Shared: .kodare/config.json"
    : source === "local"
      ? "This machine: .kodare/settings.json"
      : "Not set in the project: the global setting or the default";
}

export function SharedConfigSection({
  projectId,
  services,
}: {
  projectId: string;
  services: ProjectSettingsServices;
}) {
  const shared = useStore(services.store, (s) => s.byProject[projectId]?.shared ?? null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);
  /** "Not now" on the .gitignore offer: hidden until the Settings tab is opened again. */
  const [declined, setDeclined] = useState(false);
  if (!shared) return null;
  const run = (what: () => Promise<void>, done: string) => {
    setBusy(true);
    setNote(null);
    what()
      .then(
        () => setNote({ error: false, text: done }),
        (e: unknown) => {
          const err = toIpcError(e);
          setNote({
            error: true,
            text:
              err.kind === "Changed"
                ? `${err.message}. The view now shows the files as they are.`
                : err.message,
          });
        },
      )
      .finally(() => setBusy(false));
  };
  const baseline = () => services.store.getState().byProject[projectId]?.version ?? null;
  const gitignore = shared.gitignore;
  const share = services.share;
  const gitignoreShare = services.gitignoreShare;
  return (
    <Sub id="settings-project-shared" title="Shared with the project">
      <p className="settings__note">
        The Jira site and project keys, the widgets and their order, and an AI workspace folder
        inside the project are kept in <code>.kodare/config.json</code>, which is committed with the
        project. Everything else — the e-mail, tokens, absolute paths and folders outside the
        project — stays on this machine in <code>.kodare/settings.json</code>, which wins over
        config.json.
      </p>
      <dl className="settings__values" aria-label="Where the shared settings come from">
        {SHAREABLE_SETTINGS.map((key) => (
          <Fragment key={key}>
            <dt>{SHAREABLE_LABELS[key]}</dt>
            <dd>{sourceText(shared.sources[key])}</dd>
          </Fragment>
        ))}
      </dl>
      {share && shared.movable.length > 0 && (
        <DialogCard
          tone="info"
          title="Share these settings with the project?"
          actions={
            <DialogButton
              kind="accent"
              disabled={busy}
              onClick={() =>
                run(
                  () => share(projectId, shared.movable, baseline()),
                  "Moved to .kodare/config.json.",
                )
              }
            >
              Move to config.json
            </DialogButton>
          }
        >
          <p>
            Set on this machine only, in <code>.kodare/settings.json</code>:{" "}
            {shared.movable.map((k) => SHAREABLE_LABELS[k]).join(", ")}. Moving them puts them in{" "}
            <code>.kodare/config.json</code>, shared with everyone who gets the project.
          </p>
        </DialogCard>
      )}
      {gitignoreShare && gitignore.state === "offer" && !declined && (
        <DialogCard
          tone="info"
          title="Let Git see .kodare/config.json?"
          actions={
            <>
              <DialogButton
                kind="accent"
                disabled={busy}
                onClick={() =>
                  run(
                    () => gitignoreShare(projectId, gitignore.current),
                    "Git now sees .kodare/config.json.",
                  )
                }
              >
                Change .gitignore
              </DialogButton>
              <DialogButton disabled={busy} onClick={() => setDeclined(true)}>
                Not now
              </DialogButton>
            </>
          }
        >
          <p>
            <code>.kodare/.gitignore</code> hides every file in <code>.kodare/</code> from Git, so
            the shared settings are not committed. Kodare can add an exception for{" "}
            <code>config.json</code>; nothing else in <code>.kodare/</code> changes.
          </p>
          <div className="settings__preview" aria-label="The change to .kodare/.gitignore">
            <p className="settings__note">Now:</p>
            <pre>{gitignore.current === null ? "(no file)" : visible(gitignore.current)}</pre>
            <p className="settings__note">After:</p>
            <pre>{visible(gitignore.proposed)}</pre>
          </div>
        </DialogCard>
      )}
      {gitignore.state === "unavailable" && (
        <p className="settings__note">
          Kodare cannot change <code>.kodare/.gitignore</code>: {visible(gitignore.reason)}.
        </p>
      )}
      {note && (
        <p
          className={`settings__status${note.error ? " settings__status--error" : ""}`}
          role={note.error ? "alert" : "status"}
        >
          {visible(note.text)}
        </p>
      )}
    </Sub>
  );
}
