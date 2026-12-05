// The AI workspace, step 1 of Settings › This project › Kodare in this project (T-M5-08, D-139, TASK-000111; REQ-AIW-04..09,
// AC-M5-12): where it is and its state on the step's line; below it the effective path with where its value comes
// from, what its owner record and lock say, the previous location after a change (AC-M5-05), and the actions — Create
// folder, Create folders with its report, Take ownership (after a confirmation, only where no other open project holds
// the lock, H9), Check again, Show in Files — and Change folder…: a dialog that says what changes (decisions, tasks and
// the worklog are read from the new folder; nothing is moved), offers the rebuild prompt to move the material into
// Kodare's layout, or just switches (DEC-000051 q11; it replaces the field saved on blur). A path outside the project
// that is not confirmed points to Trust below (D-135). After every action the status is asked again, so the worklog
// and the Explorer node follow (T-M5-06).
import { useEffect, useRef, useState, type ReactNode } from "react";
import { focusAfterDialog } from "../Dialog";
import { toIpcError } from "../../ipc/errors";
import type { AiwsInitReport, AiwsStatus, EffectiveSettings } from "../../ipc/types";
import {
  aiwsActions,
  browsable,
  ownerNotes,
  shownAiwsPath,
  SOURCE_TEXT,
  STATE_TEXT,
} from "../../state/aiwsView";
import type { AiwsServices } from "../../session/aiwsActions";
import { visible } from "../../widgets/git/visible";
import { DialogButton, DialogCard } from "../common/DialogCard";
import {
  olderLayout,
  RebuildQuestion,
  useRebuildQuestion,
  type RebuildServices,
} from "../integration/IntegrationSection";
import { aiwsText } from "../integration/integration";
import { failedMessage } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { Step } from "./Step";
import { useStatusNote } from "./statusNote";

/** Whether the AI workspace needs nothing from the user: usable, its own, and no previous location to look at. */
export const aiwsDone = (status: AiwsStatus | null): boolean =>
  status !== null && !aiwsText(status).attention && status.previous === null;

/**
 * The step "AI workspace" (D-111): `aiWorkspace.directory` in the project's own file; empty: the default. A folder
 * inside the project or outside it (relative with `..`, absolute, `~/…`): every consumer uses the resolver since
 * T-M5-06. A value Kodare writes here counts as confirmed (D-112); a trusted project needs none (D-135). `status` is
 * the card's (live from `services.aiws`, or read once); the actions need `services.aiws`.
 */
export function AiwsStep({
  n,
  projectId,
  services,
  settings,
  status,
  error = null,
  rebuild,
}: {
  n: number;
  projectId: string;
  services: ProjectSettingsServices;
  settings: EffectiveSettings | null;
  /** The AI workspace's status; null while it is not known. */
  status: AiwsStatus | null;
  /** Why the status could not be read. */
  error?: string | null;
  /** The rebuild prompt, which Change folder… offers for a switch to Kodare's layout. */
  rebuild?: RebuildServices;
}) {
  const [changing, setChanging] = useState(false);
  const changer = useRef<HTMLButtonElement>(null);
  const [note, setNote] = useStatusNote<{ error: boolean; text: string }>();
  const question = useRebuildQuestion(projectId, rebuild);
  const ai = settings?.aiWorkspace;
  const configured = status?.configured ?? ai?.projectDirectory ?? ai?.defaultDirectory ?? "";
  const state =
    status !== null
      ? aiwsText(status).text
      : error !== null
        ? `The AI workspace cannot be read: ${error}`
        : configured !== ""
          ? `${configured} (not checked)`
          : "…";
  const closeChange = () => {
    setChanging(false);
    focusAfterDialog(() => changer.current);
  };
  return (
    <Step
      n={n}
      id="settings-ai-workspace"
      title="AI workspace"
      state={visible(state)}
      done={aiwsDone(status)}
    >
      {status && <AiwsFacts status={status} />}
      {status && services.aiws ? (
        <AiwsActions projectId={projectId} aiws={services.aiws} status={status}>
          {ai && (
            <button
              ref={changer}
              type="button"
              disabled={changing}
              onClick={() => setChanging(true)}
            >
              Change folder…
            </button>
          )}
        </AiwsActions>
      ) : (
        ai && (
          <div className="settings__actions">
            <button
              ref={changer}
              type="button"
              disabled={changing}
              onClick={() => setChanging(true)}
            >
              Change folder…
            </button>
          </div>
        )
      )}
      {changing && ai && (
        <ChangeFolder
          projectId={projectId}
          services={services}
          projectDirectory={ai.projectDirectory}
          defaultDirectory={ai.defaultDirectory}
          status={status}
          canRebuild={rebuild !== undefined && olderLayout(status)}
          rebuildBusy={question.busy}
          onClose={closeChange}
          onSwitched={(text) => {
            closeChange();
            setNote({ error: false, text });
          }}
          onRebuild={(onFailed) => question.ask(onFailed, () => setChanging(false))}
        />
      )}
      {question.prompt && rebuild && (
        <RebuildQuestion
          projectId={projectId}
          init={rebuild.init}
          prompt={question.prompt}
          onClose={() => {
            question.close();
            focusAfterDialog(() => changer.current);
          }}
          onDone={(text) => {
            question.close();
            focusAfterDialog(() => changer.current);
            setNote({ error: false, text });
          }}
        />
      )}
      {note && (
        <p
          className={`settings__status${note.error ? " settings__status--error" : ""}`}
          role={note.error ? "alert" : "status"}
        >
          {visible(note.text)}
        </p>
      )}
    </Step>
  );
}

/** A backend reason ("it is a hidden folder …") as the start of a sentence. */
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** Where the AI workspace is, where that comes from, its state, cautions and owner notes. */
function AiwsFacts({ status }: { status: AiwsStatus }) {
  const text = STATE_TEXT[status.state];
  const caution = status.caution;
  return (
    <>
      <dl className="settings__facts">
        <dt>Location</dt>
        <dd>
          <code title={status.path}>{visible(shownAiwsPath(status))}</code>
          {status.insideRoot ? " (in the project)" : " (outside the project)"}
        </dd>
        <dt>From</dt>
        <dd>
          {SOURCE_TEXT[status.source]}: <code>{visible(status.configured)}</code>
        </dd>
        <dt>State</dt>
        <dd className={`settings__aiws-state settings__aiws-state--${status.state}`}>
          {text.label} — {text.explanation}
        </dd>
        {/* A standing state of the folder: a line of the facts, not a card (TASK-000089). */}
        {caution && (
          <>
            <dt>{status.state === "refused" ? "Refused" : "Caution"}</dt>
            <dd
              className={`settings__aiws-caution settings__aiws-note--${status.state === "refused" ? "error" : "warning"}`}
              aria-label={
                status.state === "refused"
                  ? "Kodare does not use this folder as an AI workspace"
                  : "This AI workspace is a sensitive folder"
              }
            >
              {status.state === "refused"
                ? `${sentence(visible(caution))}. Nothing there is shown or written; choose another folder (Change folder…).`
                : `${sentence(visible(caution))}. Choose another folder unless you mean it.`}
            </dd>
          </>
        )}
      </dl>
      {status.state === "unconfirmed" && (
        <p className="settings__note">Kodare uses it once you trust this project (Trust, below).</p>
      )}
      {ownerNotes(status).map((n) => (
        <p
          key={n.text}
          className={`settings__note settings__aiws-note settings__aiws-note--${n.tone}`}
        >
          {visible(n.text)}
        </p>
      ))}
    </>
  );
}

type Pending = "create" | "initialize" | "takeOwnership" | "dismiss" | "checkAgain" | null;

/** The actions the state allows (aiwsActions), Show in Files, and `children` (Change folder…) last. */
function AiwsActions({
  projectId,
  aiws,
  status,
  children,
}: {
  projectId: string;
  aiws: AiwsServices;
  status: AiwsStatus;
  children?: ReactNode;
}) {
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<AiwsInitReport | null>(null);
  const [confirmTake, setConfirmTake] = useState(false);
  // The question is modal (TASK-000085): when it closes, the focus goes back to the button that asked.
  const asker = useRef<HTMLButtonElement>(null);
  const closeTake = () => {
    setConfirmTake(false);
    focusAfterDialog(() => asker.current);
  };
  // Another AI workspace: the last report, question and failure were about the old one.
  const path = status.path;
  useEffect(() => {
    setReport(null);
    setConfirmTake(false);
    setError(null);
  }, [path]);

  const run = (what: Exclude<Pending, null>, action: () => Promise<unknown>) => {
    setPending(what);
    setError(null);
    action()
      .catch((e: unknown) => setError(toIpcError(e).message))
      .finally(() => setPending(null));
  };
  const actions = aiwsActions(status);
  const busy = pending !== null;
  const dismiss = (previous: string) =>
    run("dismiss", () => aiws.dismissPrevious(projectId, previous));

  return (
    <div className="settings__aiws">
      {status.previous && <PreviousLocation status={status} onDismiss={dismiss} busy={busy} />}
      <div className="settings__actions">
        {actions.includes("create") && (
          <DialogButton
            kind="accent"
            disabled={busy}
            onClick={() => run("create", () => aiws.create(projectId, status.path))}
          >
            Create folder
          </DialogButton>
        )}
        {actions.includes("initialize") && (
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run("initialize", () =>
                aiws.initialize(projectId, status.path).then((r) => setReport(r)),
              )
            }
          >
            Create folders
          </button>
        )}
        {actions.includes("takeOwnership") && !confirmTake && (
          <button ref={asker} type="button" disabled={busy} onClick={() => setConfirmTake(true)}>
            Take ownership…
          </button>
        )}
        {actions.includes("checkAgain") && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run("checkAgain", () => aiws.refresh(projectId))}
          >
            Check again
          </button>
        )}
        {status.state !== "refused" && (browsable(status) || status.insideRoot) && (
          <button type="button" onClick={() => aiws.showInFiles(projectId)}>
            Show in Files
          </button>
        )}
        {children}
        {busy && <span className="settings__note">Working…</span>}
      </div>
      {confirmTake && (
        <DialogCard
          modal
          tone="warning"
          className="settings__confirm"
          label="Take ownership"
          title={
            <>
              Take ownership of <code>{visible(status.path)}</code>?
            </>
          }
          onEscape={closeTake}
          actions={
            <>
              <DialogButton
                kind="danger"
                disabled={busy}
                onClick={() => {
                  closeTake();
                  run("takeOwnership", () => aiws.takeOwnership(projectId, status.path));
                }}
              >
                Take ownership
              </DialogButton>
              {/* The safe answer has the focus (the button that asked is gone). */}
              <DialogButton autoFocus onClick={closeTake}>
                Cancel
              </DialogButton>
            </>
          }
        >
          <p>
            Its owner record will name this project;{" "}
            {status.owner?.kind === "other"
              ? `${visible(status.owner.name)} `
              : "a project it named "}
            will then be refused there (no worklog, no resume line). Nothing else in the folder is
            changed.
          </p>
        </DialogCard>
      )}
      {error && (
        <p className="settings__status settings__status--error" role="alert">
          {visible(error)}
        </p>
      )}
      {report && <InitReport report={report} />}
    </div>
  );
}

/** The value as the dialog compares it: trimmed; empty is "the default" (null, the key removed). */
const folderValue = (text: string): string | null => (text.trim() === "" ? null : text.trim());

/** Whether `value` names the project's `.kodare/` (Kodare's layout). */
const isLayout = (value: string | null): boolean =>
  value !== null && value.replace(/^\.\/+/, "").replace(/\/+$/, "") === ".kodare";

/**
 * Change folder… (DEC-000051 q11): the new folder, what switching does — Kodare reads decisions, tasks and the worklog
 * from it, nothing is moved — and the answers: Switch; for a switch from the older layout to `.kodare`, also the
 * rebuild prompt that has Claude Code move the material first (it asks the user to switch when done). A refused value
 * is said in the dialog, which stays open.
 */
function ChangeFolder({
  projectId,
  services,
  projectDirectory,
  defaultDirectory,
  status,
  canRebuild,
  rebuildBusy,
  onClose,
  onSwitched,
  onRebuild,
}: {
  projectId: string;
  services: ProjectSettingsServices;
  projectDirectory: string | null;
  defaultDirectory: string;
  status: AiwsStatus | null;
  /** The AI workspace is the older layout and the rebuild prompt can be given. */
  canRebuild: boolean;
  rebuildBusy: boolean;
  onClose(): void;
  onSwitched(text: string): void;
  /** Opens the rebuild question instead (this dialog closes when it is ready); a failure comes back in `onFailed`. */
  onRebuild(onFailed: (text: string) => void): void;
}) {
  const [text, setText] = useState(projectDirectory ?? "");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const next = folderValue(text);
  const unchanged = next === (projectDirectory ?? null);
  const rebuild = canRebuild && isLayout(next);
  const nextShown = next ?? `Kodare's default (${defaultDirectory})`;
  const current = status ? shownAiwsPath(status) : (projectDirectory ?? defaultDirectory);
  const working = busy || rebuildBusy;
  const switchNow = () => {
    if (unchanged || working) return;
    setBusy(true);
    setFailed(null);
    services
      .write(
        projectId,
        [{ key: "aiWorkspace.directory", value: next }],
        services.store.getState().byProject[projectId]?.version ?? null,
      )
      .then(
        () => onSwitched(`The AI workspace is now ${nextShown}.`),
        (e: unknown) => setFailed(failedMessage(e)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <DialogCard
      modal
      tone="info"
      title="Change the AI workspace folder?"
      onEscape={onClose}
      actions={
        <>
          {rebuild && (
            <DialogButton
              kind="accent"
              disabled={working}
              onClick={() => {
                setFailed(null);
                onRebuild(setFailed);
              }}
            >
              Ask Claude Code to move it…
            </DialogButton>
          )}
          <DialogButton
            kind={rebuild ? "neutral" : "accent"}
            disabled={working || unchanged}
            onClick={switchNow}
          >
            {rebuild ? "Switch without moving" : "Switch"}
          </DialogButton>
          <DialogButton disabled={busy} onClick={onClose}>
            Cancel
          </DialogButton>
        </>
      }
      after={
        failed !== null ? (
          <p className="dialog-card__error" role="alert">
            {visible(failed)}
          </p>
        ) : null
      }
    >
      <label className="settings__dialog-field">
        <span>New folder</span>
        <input
          type="text"
          value={text}
          spellCheck={false}
          autoFocus
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !rebuild) {
              e.preventDefault();
              switchNow();
            }
          }}
        />
      </label>
      <p className="settings__note">
        Relative to the project (.kodare, workspace, docs/ai) or outside it (../ai, ~/ai/project or
        an absolute path). Empty: Kodare&apos;s default ({visible(defaultDirectory)}).
      </p>
      <p>
        Kodare then reads the decisions, tasks and worklog from <code>{visible(nextShown)}</code>.
        Nothing is moved: what is in <code>{visible(current)}</code> stays there, and this step
        shows it as the previous location until you dismiss it.
      </p>
      {rebuild && (
        <p>
          Claude Code can move the material into <code>.kodare/</code> first: it plans the moves,
          asks you to approve them as a decision, moves nothing before your answer, and asks you to
          switch when it is done.
        </p>
      )}
    </DialogCard>
  );
}

function PreviousLocation({
  status,
  busy,
  onDismiss,
}: {
  status: AiwsStatus;
  busy: boolean;
  onDismiss(path: string): void;
}) {
  const previous = status.previous!;
  const entries =
    previous.entries === null
      ? STATE_TEXT[previous.state].label.toLowerCase()
      : `still holds ${previous.entries} ${previous.entries === 1 ? "entry" : "entries"}`;
  return (
    <div className="settings__aiws-previous" role="group" aria-label="Location changed">
      <p className="settings__note">
        Previous location: <code>{visible(previous.path)}</code> ({entries}; nothing was moved)
      </p>
      <p className="settings__note">
        New location: <code>{visible(status.path)}</code>
      </p>
      <button type="button" disabled={busy} onClick={() => onDismiss(previous.path)}>
        Dismiss
      </button>
    </div>
  );
}

const KEPT_TEXT: Record<AiwsInitReport["userFiles"][number]["reason"], string> = {
  differs: "your own content",
  link: "a link, not followed",
  notAFile: "not a file",
  notAFolder: "not a folder; nothing created beneath it",
  unreadable: "cannot be read",
};

/** What Create folders did (T-M5-05, AC-M5-10). */
function InitReport({ report }: { report: AiwsInitReport }) {
  const created = [...report.createdDirs.map((d) => `${d}/`), ...report.createdFiles];
  const list = (title: string, items: string[]) =>
    items.length > 0 && (
      <div className="settings__report-group">
        <p className="settings__note">{title}</p>
        <ul className="settings__report-list">
          {items.map((i) => (
            <li key={i}>
              <code>{visible(i)}</code>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <div className="settings__report" role="region" aria-label="Create folders report">
      {created.length === 0 &&
      report.userFiles.length === 0 &&
      report.newerAvailable.length === 0 ? (
        <p className="settings__note">Everything was already there; nothing was changed.</p>
      ) : null}
      {list("Created:", created)}
      {list("Already there:", report.existing)}
      {list(
        "Your files, left unchanged:",
        report.userFiles.map((u) => `${u.path} (${KEPT_TEXT[u.reason]})`),
      )}
      {list(
        "Newer template versions (left unchanged):",
        report.newerAvailable.map(
          (n) => `${n.path} (version ${n.onDisk} on disk, ${n.bundled} in Kodare)`,
        ),
      )}
    </div>
  );
}
