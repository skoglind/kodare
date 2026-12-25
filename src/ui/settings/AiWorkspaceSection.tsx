// After every action the status is asked again, so the worklog and the Explorer node follow.
import { useEffect, useState, type ReactNode } from "react";
import type { AiwsInitReport, AiwsStatus, EffectiveSettings } from "../../ipc/types";
import {
  aiwsActions,
  browsable,
  cautionNote,
  ownerNotes,
  shownAiwsPath,
  STATE_TEXT,
} from "../../state/aiwsView";
import type { AiwsServices } from "../../session/aiwsActions";
import { visible } from "../../text/visible";
import { Button } from "../common/Button";
import { ConfirmCard, DialogCard } from "../common/DialogCard";
import { aiwsText } from "../integration/integration";
import { useAction } from "../useAction";
import { failedMessage } from "./fields";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { Step } from "./Step";
import { useStatusNote } from "./statusNote";
import { StatusLine } from "./StatusLine";
import { ErrorLine } from "../common/loadStates";

/** `DEFAULT_AI_WORKSPACE` in the backend. */
const DEFAULT_AIWS = "workspace";

/** Usable, its own, and no previous location to look at. */
const aiwsDone = (status: AiwsStatus | null): boolean =>
  status !== null && !aiwsText(status).attention && status.previous === null;

/**
 * A folder inside the project or outside it (relative with `..`, absolute, `~/…`); a value Kodare
 * writes here counts as confirmed. The actions need `services.aiws`.
 */
export function AiwsStep({
  n,
  projectId,
  services,
  settings,
  status,
  error = null,
}: {
  n: number;
  projectId: string;
  services: ProjectSettingsServices;
  settings: EffectiveSettings | null;
  /** Null while it is not known. */
  status: AiwsStatus | null;
  error?: string | null;
}) {
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useStatusNote();
  const ai = settings?.aiWorkspace;
  const configured = status?.configured ?? ai?.projectDirectory ?? DEFAULT_AIWS;
  const state =
    status !== null
      ? aiwsText(status).text
      : error !== null
        ? `Cannot be read: ${error}`
        : configured !== ""
          ? `${configured} (not checked)`
          : "…";
  const closeChange = () => setChanging(false);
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
            <Button disabled={changing} onClick={() => setChanging(true)}>
              Change folder…
            </Button>
          )}
        </AiwsActions>
      ) : (
        ai && (
          <div className="settings__actions">
            <Button disabled={changing} onClick={() => setChanging(true)}>
              Change folder…
            </Button>
          </div>
        )
      )}
      {changing && ai && (
        <ChangeFolder
          projectId={projectId}
          services={services}
          projectDirectory={ai.projectDirectory}
          status={status}
          onClose={closeChange}
          onSwitched={(text) => {
            closeChange();
            setNote({ error: false, text });
          }}
        />
      )}
      {note && <StatusLine note={note} />}
    </Step>
  );
}

/** What the step's line does not say. */
function AiwsFacts({ status }: { status: AiwsStatus }) {
  // A refusal's reason is on the step's line.
  const caution = status.state === "refused" ? null : cautionNote(status);
  const notes = [...(caution ? [caution] : []), ...ownerNotes(status)];
  return (
    <>
      {!status.insideRoot && (
        <p className="settings__note">
          <code>{visible(status.path)}</code> (outside the project)
        </p>
      )}
      {status.state === "refused" && <p className="settings__note">Choose another folder.</p>}
      {status.state === "unconfirmed" && (
        <p className="settings__note">Trust the project to use it.</p>
      )}
      {notes.map((n) => (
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
  const { busy, error, setError, run } = useAction();
  const [report, setReport] = useState<AiwsInitReport | null>(null);
  const [confirmTake, setConfirmTake] = useState(false);
  const closeTake = () => setConfirmTake(false);
  // Another AI workspace: the last report, question and failure were about the old one.
  const path = status.path;
  useEffect(() => {
    setReport(null);
    setConfirmTake(false);
    setError(null);
  }, [path, setError]);

  const actions = aiwsActions(status);
  const dismiss = (previous: string) => run(() => aiws.dismissPrevious(projectId, previous));

  return (
    <div className="settings__aiws">
      {status.previous && <PreviousLocation status={status} onDismiss={dismiss} busy={busy} />}
      <div className="settings__actions">
        {actions.includes("create") && (
          <Button busy={busy} onClick={() => run(() => aiws.create(projectId, status.path))}>
            Create folder
          </Button>
        )}
        {actions.includes("initialize") && (
          <Button
            busy={busy}
            onClick={() => run(() => aiws.initialize(projectId, status.path), setReport)}
          >
            Create folders
          </Button>
        )}
        {actions.includes("takeOwnership") && (
          <Button busy={busy} onClick={() => setConfirmTake(true)}>
            Take ownership…
          </Button>
        )}
        {actions.includes("checkAgain") && (
          <Button busy={busy} onClick={() => run(() => aiws.refresh(projectId))}>
            Check again
          </Button>
        )}
        {status.state !== "refused" && (browsable(status) || status.insideRoot) && (
          <Button onClick={() => aiws.showInFiles(projectId)}>Show in the Files tab</Button>
        )}
        {children}
        {busy && <span className="settings__note">Working…</span>}
      </div>
      {confirmTake && (
        <ConfirmCard
          modal
          tone="warning"
          className="settings__confirm"
          label="Take ownership"
          title={
            <>
              Take ownership of <code>{visible(status.path)}</code>?
            </>
          }
          confirm="Take ownership"
          busy={busy}
          onConfirm={() => {
            closeTake();
            run(() => aiws.takeOwnership(projectId, status.path));
          }}
          onCancel={closeTake}
        >
          <p>
            Kodare then writes nothing there for{" "}
            {status.owner?.kind === "other"
              ? visible(status.owner.name)
              : "a project it belonged to"}
            . Nothing else in the folder changes.
          </p>
        </ConfirmCard>
      )}
      {error && <ErrorLine>{visible(error)}</ErrorLine>}
      {report && <InitReport report={report} />}
    </div>
  );
}

/** Trimmed; empty is "the default" (null, the key removed). */
const folderValue = (text: string): string | null => (text.trim() === "" ? null : text.trim());

/** Nothing is moved by a switch. A refused value is said in the dialog, which stays open. */
function ChangeFolder({
  projectId,
  services,
  projectDirectory,
  status,
  onClose,
  onSwitched,
}: {
  projectId: string;
  services: ProjectSettingsServices;
  projectDirectory: string | null;
  status: AiwsStatus | null;
  onClose(): void;
  onSwitched(text: string): void;
}) {
  const [text, setText] = useState(projectDirectory ?? "");
  const { busy, error: failed, run } = useAction(failedMessage);
  const next = folderValue(text);
  const unchanged = next === (projectDirectory ?? null);
  const nextShown = next ?? DEFAULT_AIWS;
  const current = status ? shownAiwsPath(status) : (projectDirectory ?? DEFAULT_AIWS);
  const switchNow = () => {
    if (busy || unchanged) return;
    run(
      () => services.write(projectId, [{ key: "aiWorkspace.directory", value: next }]),
      () => onSwitched(`The AI workspace is now ${nextShown}.`),
    );
  };
  return (
    <DialogCard
      modal
      tone="info"
      title="Change the AI workspace folder"
      onEscape={onClose}
      actions={
        <>
          <Button kind="primary" busy={busy} disabled={unchanged} onClick={switchNow}>
            Switch
          </Button>
          <Button busy={busy} onClick={onClose}>
            Cancel
          </Button>
        </>
      }
      error={failed}
    >
      <label className="settings__dialog-field">
        <span>New folder</span>
        <input
          type="text"
          value={text}
          spellCheck={false}
          autoFocus
          readOnly={busy}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              switchNow();
            }
          }}
        />
      </label>
      <p className="settings__note">
        Relative to the project, ~/… or an absolute path. Empty: {DEFAULT_AIWS}
      </p>
      {!unchanged && (
        <p>
          Kodare then uses <code>{visible(nextShown)}</code>. Nothing is moved from{" "}
          <code>{visible(current)}</code>.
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
      : `${previous.entries} ${previous.entries === 1 ? "entry" : "entries"}`;
  return (
    <div className="settings__aiws-previous" role="group" aria-label="Location changed">
      <p className="settings__note">
        Previous location: <code>{visible(previous.path)}</code> ({entries}, not moved)
      </p>
      <Button busy={busy} onClick={() => onDismiss(previous.path)}>
        Dismiss
      </Button>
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
        <p className="settings__note">Nothing to create</p>
      ) : null}
      {list("Created:", created)}
      {list(
        "Your files, left unchanged:",
        report.userFiles.map((u) => `${u.path} (${KEPT_TEXT[u.reason]})`),
      )}
      {list(
        "Older than Kodare's, left unchanged:",
        report.newerAvailable.map((n) => `${n.path} v${n.onDisk} → v${n.bundled}`),
      )}
    </div>
  );
}
