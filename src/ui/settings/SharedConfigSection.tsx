// Settings › Project › Advanced › Where each value comes from (Q2, D-132, D-137, D-147; TASK-000112): which of the project's shareable settings
// come from `.kodare/config.json` (committed, shared with everyone who clones the project) and which from this
// machine's `.kodare/settings.json`, and the offer to move shareable values from the local file into config.json (never
// moved silently). Read order: global < config.json < settings.json. What goes to Git is the step "Share in Git" of
// Kodare in this project (TASK-000111, ShareStep below): in the Kodare layout (TASK-000078, the AI workspace is
// `.kodare/`) nothing of `.kodare/` is in Git until the user ticks it, `config.json` among the items; in the older
// layout, the `config.json` exception to `.kodare/.gitignore`, shown as a preview and written only on the user's click.
import { Fragment, useRef, useState } from "react";
import { focusAfterDialog } from "../Dialog";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type {
  LayoutShareStatus,
  ProjectSource,
  ShareableSetting,
  SharedConfig,
} from "../../ipc/types";
import { SHAREABLE_SETTINGS } from "../../ipc/types";
import { visible } from "../../widgets/git/visible";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { Note, Sub } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { Step } from "./Step";
import { useStatusNote } from "./statusNote";

/** How each shareable key is named in the list. */
export const SHAREABLE_LABELS: Record<ShareableSetting, string> = {
  "jira.url": "Jira site",
  "jira.projects": "Jira project keys",
  "jira.jql": "Jira search (JQL)",
  "workspace.widgets": "Widgets and their order",
  "aiWorkspace.directory": "AI workspace folder (inside the project)",
  "explorer.exclude": "Excluded files",
  "documents.indentWith": "Indent with (tabs or spaces)",
  "documents.tabWidth": "Tab width",
};

/** Shareable keys a Global control also sets (TASK-000103): not set in the project, the global setting applies. */
const GLOBAL_DEFAULT: ReadonlySet<ShareableSetting> = new Set<ShareableSetting>([
  "documents.indentWith",
  "documents.tabWidth",
]);

/** Where a value comes from, as the list says it. Not set in the project: the default — no Global control sets the
 * Jira site, keys or search, the widgets or the AI workspace folder (DEC-000051); the excluded files add to the global
 * list, which applies either way; the indentation (TASK-000103) is the global setting's. */
export function sourceText(source: ProjectSource | undefined, globalDefault = false): string {
  return source === "shared"
    ? "Shared: .kodare/config.json"
    : source === "local"
      ? "This machine: .kodare/settings.json"
      : globalDefault
        ? "Not set in the project: the global setting"
        : "Not set in the project: the default";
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
  if (!shared) return null;
  const share = services.share;
  const layout = shared.layout;
  const baseline = () => services.store.getState().byProject[projectId]?.version ?? null;
  const move = () => {
    if (!share) return;
    setBusy(true);
    setNote(null);
    share(projectId, shared.movable, baseline())
      .then(
        () => setNote({ error: false, text: "Moved to .kodare/config.json." }),
        (e: unknown) => setNote({ error: true, text: refusal(e) }),
      )
      .finally(() => setBusy(false));
  };
  return (
    <Sub
      id="settings-project-shared"
      title="Where each value comes from"
      more={
        "Everything else — the e-mail, tokens, absolute paths and folders outside the project — stays on this " +
        "machine in .kodare/settings.json, which wins over config.json."
      }
    >
      <p className="settings__note">
        The Jira site and keys, the widgets, an AI workspace folder inside the project, the excluded
        files and the indentation are kept in <code>.kodare/config.json</code>,{" "}
        {layout
          ? "committed when it is shared in Git (Kodare in this project, above)"
          : "committed with the project"}
        .
      </p>
      {/* TASK-000112: in Settings › Project › Advanced, so the list is no longer folded on its own. */}
      <dl className="settings__values" aria-label="Where the shared settings come from">
        {SHAREABLE_SETTINGS.map((key) => (
          <Fragment key={key}>
            <dt>{SHAREABLE_LABELS[key]}</dt>
            <dd>{sourceText(shared.sources[key], GLOBAL_DEFAULT.has(key))}</dd>
          </Fragment>
        ))}
      </dl>
      {/* The standing state below is a settings row (TASK-000089); sharing in Git is the last step of Kodare in this
          project (TASK-000111). */}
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
            <DialogButton kind="accent" disabled={busy} onClick={move}>
              Move to config.json
            </DialogButton>
          </span>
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
    </Sub>
  );
}

/** A refused write as the view says it: a file changed meanwhile is shown as it is now. */
function refusal(e: unknown): string {
  const err = toIpcError(e);
  return err.kind === "Changed"
    ? `${err.message}. The view now shows the files as they are.`
    : err.message;
}

/** Whether the project offers a step "Share in Git": what of `.kodare/` (Kodare's layout), or config.json (older). */
export function hasShareStep(
  services: ProjectSettingsServices,
  shared: SharedConfig | null,
): boolean {
  if (!shared) return false;
  return shared.layout ? services.layoutShare !== undefined : services.gitignoreShare !== undefined;
}

/**
 * The step "Share in Git" of Kodare in this project (TASK-000078, TASK-000111, Q2, D-147): in Kodare's layout, each
 * item of `.kodare/` saying whether it goes to Git or stays here, and the button naming how many go ("Share 3 in
 * Git"), which rewrites `.kodare/.gitignore`; in the older layout, the `config.json` exception to `.kodare/.gitignore`,
 * shown as a preview and written only on the user's click. A choice, not a task: folded to its line unless Kodare
 * cannot change the file or Git does not see config.json.
 */
export function ShareStep({
  n,
  projectId,
  services,
}: {
  n: number;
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
  if (!shared || !hasShareStep(services, shared)) return null;
  const run = (what: () => Promise<void>, done: string) => {
    setBusy(true);
    setNote(null);
    what()
      .then(
        () => setNote({ error: false, text: done }),
        (e: unknown) => setNote({ error: true, text: refusal(e) }),
      )
      .finally(() => setBusy(false));
  };
  const layout = shared.layout;
  const outcome = note && (
    <p
      className={`settings__status${note.error ? " settings__status--error" : ""}`}
      role={note.error ? "alert" : "status"}
    >
      {visible(note.text)}
    </p>
  );
  const props = { n, id: "settings-project-share", title: "Share in Git" };
  if (layout && services.layoutShare) {
    const save = services.layoutShare;
    const sharedNow = layout.items.filter((i) => i.shared);
    const state =
      layout.problem !== null
        ? "What goes to Git cannot be changed here"
        : sharedNow.length === 0
          ? "Nothing of .kodare/ goes to Git: everything stays on this machine"
          : `${sharedNow.length} of ${layout.items.length} go to Git: ${sharedNow.map((i) => i.name).join(", ")}`;
    return (
      <Step {...props} state={visible(state)} done={layout.problem === null}>
        <LayoutShare
          key={layout.current ?? ""}
          status={layout}
          busy={busy}
          save={(names) =>
            run(
              () => save(projectId, names, layout.current),
              names.length === 0
                ? "Nothing in .kodare/ is shared in Git now."
                : `Git now sees ${names.join(", ")} in .kodare/.`,
            )
          }
        />
        {outcome}
      </Step>
    );
  }
  const gitignoreShare = services.gitignoreShare!;
  const gitignore = shared.gitignore;
  const state =
    gitignore.state === "shared"
      ? "Git sees .kodare/config.json: the shared settings are committed with the project"
      : gitignore.state === "offer"
        ? "Git does not see .kodare/config.json"
        : "config.json cannot be shared from here";
  return (
    <Step {...props} state={state} done={gitignore.state === "shared"}>
      {gitignore.state === "offer" && (
        <div className="settings__row" role="group" aria-label="Git and config.json">
          <span className="settings__label">
            <span className="settings__label-line">config.json stays here</span>
            <span className="settings__hint">
              <code>.kodare/.gitignore</code> hides it, so the shared settings are not committed
            </span>
          </span>
          <span className="settings__control">
            <DialogButton
              ref={asker}
              kind="accent"
              disabled={busy || asking}
              onClick={() => setAsking(true)}
            >
              Let Git see it…
            </DialogButton>
          </span>
        </div>
      )}
      {gitignore.state === "offer" && asking && (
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
      {gitignore.state === "unavailable" && (
        <p className="settings__note">
          Kodare cannot change <code>.kodare/.gitignore</code>: {visible(gitignore.reason)}.
        </p>
      )}
      {outcome}
    </Step>
  );
}

/** What each shareable item of `.kodare/` holds, as the list says it (TASK-000078). */
const LAYOUT_HINTS: Record<string, string> = {
  "KODARE.md": "the working method for Claude",
  "config.json": "the settings shared with the project",
  workspace: "requirements, plans and other documents",
  decisions: "the decisions and their answers",
  tasks: "the task list",
  documentation: "the project's documentation for Claude",
  worklog: "the worklog",
  changelog: "the changelog",
};

/** The Kodare layout's items of `.kodare/`, each saying whether it goes to Git; the button names how many go and
 * rewrites `.kodare/.gitignore` (TASK-000078, DEC-000025, TASK-000111). */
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
          {status.items.map((item) => {
            const on = chosen.includes(item.name);
            return (
              <label key={item.name} className="settings__row">
                <span className="settings__label">
                  <code>{item.folder ? `${item.name}/` : item.name}</code>
                  <span className="settings__hint">{LAYOUT_HINTS[item.name] ?? ""}</span>
                </span>
                <span className="settings__control">
                  <span
                    className={`settings__share-where${on ? " settings__share-where--git" : ""}`}
                  >
                    {on ? "goes to Git" : "stays here"}
                  </span>
                  <input
                    type="checkbox"
                    aria-label={`Share ${item.name} in Git`}
                    checked={on}
                    disabled={busy}
                    onChange={(e) => toggle(item.name, e.target.checked)}
                  />
                </span>
              </label>
            );
          })}
          <DialogButton
            kind="accent"
            disabled={busy || !changed}
            onClick={() => save(status.items.map((i) => i.name).filter((n) => chosen.includes(n)))}
          >
            {chosen.length === 0 ? "Share nothing in Git" : `Share ${chosen.length} in Git`}
          </DialogButton>
        </>
      )}
    </div>
  );
}
