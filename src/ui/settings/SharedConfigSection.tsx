// Settings › This project › Shared with the project (Q2, D-132, D-137, D-147): which of the project's shareable settings
// come from `.kodare/config.json` (committed, shared with everyone who clones the project) and which from this
// machine's `.kodare/settings.json`; the offer to move shareable values from the local file into config.json (never
// moved silently); and, when Git does not see config.json, the change to `.kodare/.gitignore` shown as a preview and
// written only on the user's click. Read order: global < config.json < settings.json. In the Kodare layout (TASK-000078,
// the AI workspace is `.kodare/`) nothing of `.kodare/` is in Git until the user ticks it under "Share in Git";
// `config.json` is one of those items there, and the config.json offer does not apply.
import { Fragment, useRef, useState } from "react";
import { focusAfterDialog } from "../Dialog";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { LayoutShareStatus, ProjectSource, ShareableSetting } from "../../ipc/types";
import { SHAREABLE_SETTINGS } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { Note, Sub } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { useStatusNote } from "./statusNote";

/** How each shareable key is named in the list. */
export const SHAREABLE_LABELS: Record<ShareableSetting, string> = {
  "jira.url": "Jira site",
  "jira.projects": "Jira project keys",
  "jira.jql": "Jira search (JQL)",
  "workspace.widgets": "Widgets and their order",
  "aiWorkspace.directory": "AI workspace folder (inside the project)",
  "explorer.exclude": "Excluded files",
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
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  /** The .gitignore question is open (modal, asked by the row's button; TASK-000089). */
  const [asking, setAsking] = useState(false);
  const asker = useRef<HTMLButtonElement>(null);
  const closeAsk = () => {
    setAsking(false);
    focusAfterDialog(() => asker.current);
  };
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
  const layout = shared.layout;
  const share = services.share;
  const gitignoreShare = layout ? undefined : services.gitignoreShare;
  return (
    <Sub
      id="settings-project-shared"
      title="Shared with the project"
      more={
        "Everything else — the e-mail, tokens, absolute paths and folders outside the project — stays on this " +
        "machine in .kodare/settings.json, which wins over config.json."
      }
    >
      <p className="settings__note">
        The Jira site and keys, the widgets, an AI workspace folder inside the project and the
        excluded files are kept in <code>.kodare/config.json</code>,{" "}
        {layout ? "committed when it is shared in Git below" : "committed with the project"}.
      </p>
      <details className="settings__details">
        <summary>Where each comes from</summary>
        <dl className="settings__values" aria-label="Where the shared settings come from">
          {SHAREABLE_SETTINGS.map((key) => (
            <Fragment key={key}>
              <dt>{SHAREABLE_LABELS[key]}</dt>
              <dd>{sourceText(shared.sources[key])}</dd>
            </Fragment>
          ))}
        </dl>
      </details>
      {/* The standing states below are settings rows (TASK-000089); the .gitignore change is a modal question,
          asked by the row's button (DEC-000038). */}
      {share && shared.movable.length > 0 && (
        <div
          className="settings__row settings__row--attention"
          role="group"
          aria-label="Share these settings"
        >
          <span className="settings__label">
            <span className="settings__label-line">On this machine only</span>
            <span className="settings__hint">
              {shared.movable.map((k) => SHAREABLE_LABELS[k]).join(", ")}: in{" "}
              <code>.kodare/settings.json</code>, not shared with the project
            </span>
          </span>
          <span className="settings__control">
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
          </span>
        </div>
      )}
      {gitignoreShare && gitignore.state === "offer" && (
        <div
          className="settings__row settings__row--attention"
          role="group"
          aria-label="Git and config.json"
        >
          <span className="settings__label">
            <span className="settings__label-line">Git does not see config.json</span>
            <span className="settings__hint">
              <code>.kodare/.gitignore</code> hides it, so the shared settings are not committed
            </span>
          </span>
          <span className="settings__control">
            <DialogButton ref={asker} disabled={busy || asking} onClick={() => setAsking(true)}>
              Let Git see it…
            </DialogButton>
          </span>
        </div>
      )}
      {gitignoreShare && gitignore.state === "offer" && asking && (
        <DialogCard
          modal
          tone="info"
          title="Let Git see .kodare/config.json?"
          onEscape={closeAsk}
          actions={
            <>
              <DialogButton
                kind="accent"
                disabled={busy}
                onClick={() => {
                  closeAsk();
                  run(
                    () => gitignoreShare(projectId, gitignore.current),
                    "Git now sees .kodare/config.json.",
                  );
                }}
              >
                Change .gitignore
              </DialogButton>
              <DialogButton disabled={busy} onClick={closeAsk}>
                Cancel
              </DialogButton>
            </>
          }
        >
          <p>
            Kodare adds an exception for <code>config.json</code> to <code>.kodare/.gitignore</code>
            ; nothing else in <code>.kodare/</code> changes.
          </p>
          <div className="settings__preview" aria-label="The change to .kodare/.gitignore">
            <p className="settings__note">Now:</p>
            <pre>{gitignore.current === null ? "(no file)" : visible(gitignore.current)}</pre>
            <p className="settings__note">After:</p>
            <pre>{visible(gitignore.proposed)}</pre>
          </div>
        </DialogCard>
      )}
      {layout && services.layoutShare && (
        <LayoutShare
          key={layout.current ?? ""}
          status={layout}
          busy={busy}
          save={(names) =>
            run(
              () => services.layoutShare!(projectId, names, layout.current),
              names.length === 0
                ? "Nothing in .kodare/ is shared in Git now."
                : `Git now sees ${names.join(", ")} in .kodare/.`,
            )
          }
        />
      )}
      {!layout && gitignore.state === "unavailable" && (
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

/** What each shareable item of `.kodare/` holds, as the list says it (TASK-000078). */
const LAYOUT_HINTS: Record<string, string> = {
  "KODARE.md": "the working method for Claude",
  "config.json": "the shared settings above",
  workspace: "requirements, plans and other documents",
  decisions: "the decisions and their answers",
  tasks: "the task list",
  documentation: "the project's documentation for Claude",
  worklog: "the worklog",
  changelog: "the changelog",
};

/** Settings › This project › Shared with the project › Share in Git: the Kodare layout's items of `.kodare/`, ticked
 * when shared; "Share in Git" rewrites `.kodare/.gitignore` (TASK-000078, DEC-000025). */
function LayoutShare({
  status,
  busy,
  save,
}: {
  status: LayoutShareStatus;
  busy: boolean;
  save: (names: string[]) => void;
}) {
  const initial = status.items.filter((i) => i.shared).map((i) => i.name);
  const [chosen, setChosen] = useState<string[]>(initial);
  const changed =
    chosen.length !== initial.length || chosen.some((name) => !initial.includes(name));
  const toggle = (name: string, on: boolean) =>
    setChosen((now) => (on ? [...now, name] : now.filter((n) => n !== name)));
  return (
    <div className="settings__layout-share" role="group" aria-label="Share in Git">
      <h5 className="settings__subtitle">Share in Git</h5>
      <Note
        about="Share in Git"
        more="This project uses the Kodare layout: its AI workspace and everything else of Kodare's is in .kodare/, which Git does not see. Kodare writes the exceptions for what you tick into .kodare/.gitignore (your project's own .gitignore is not touched). Memory, worktrees, builds and this machine's settings are never shared."
      >
        What of <code>.kodare/</code> the people you share the project with get.
      </Note>
      {status.problem !== null ? (
        <p className="settings__note">
          Kodare cannot change <code>.kodare/.gitignore</code>: {visible(status.problem)}.
        </p>
      ) : (
        <>
          {status.items.map((item) => (
            <label key={item.name} className="settings__row">
              <span className="settings__label">
                <code>{item.folder ? `${item.name}/` : item.name}</code>
                <span className="settings__hint">{LAYOUT_HINTS[item.name] ?? ""}</span>
              </span>
              <span className="settings__control">
                <input
                  type="checkbox"
                  aria-label={`Share ${item.name} in Git`}
                  checked={chosen.includes(item.name)}
                  disabled={busy}
                  onChange={(e) => toggle(item.name, e.target.checked)}
                />
              </span>
            </label>
          ))}
          <DialogButton
            kind="accent"
            disabled={busy || !changed}
            onClick={() => save(status.items.map((i) => i.name).filter((n) => chosen.includes(n)))}
          >
            Share in Git
          </DialogButton>
        </>
      )}
    </div>
  );
}
