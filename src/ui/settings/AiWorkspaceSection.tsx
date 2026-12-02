// The AI workspace section of Settings › Project › This project (T-M5-08, D-139; REQ-AIW-04..09, AC-M5-12): the folder
// field (D-111), the effective path with where its value comes from, its state, what its owner record and lock say,
// the previous location after a change (AC-M5-05), and the actions — Create folder, Initialize structure with its
// report, Take ownership (after a confirmation, only where no other open project holds the lock, H9), Check again,
// Show in Files. A path outside the project that is not confirmed points to the Trust subsection above (D-135). After
// every action the status is asked again, so the worklog and the Explorer node follow (T-M5-06).
import { useEffect, useRef, useState } from "react";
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
import { useAiwsStatus } from "../useAiwsStatus";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { failedMessage, Field, Sub, type OnState, type SaveState } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";

/**
 * The project's AI workspace (D-111): `aiWorkspace.directory` in its own file; empty: the default. A folder inside the
 * project or outside it (relative with `..`, absolute, `~/…`): every consumer uses the resolver since T-M5-06. A value
 * Kodare writes here counts as confirmed (D-112); a trusted project needs none (D-135).
 */
export function AiWorkspaceSection({
  projectId,
  services,
  settings,
  onState,
}: {
  projectId: string;
  services: ProjectSettingsServices;
  settings: EffectiveSettings | null;
  onState: OnState;
}) {
  if (!settings) return null;
  const ai = settings.aiWorkspace;
  const at = "aiWorkspace.directory";
  const save = (v: string): Promise<SaveState> => {
    const value = v.trim() === "" ? null : v.trim();
    onState({ kind: "saving" }, at);
    return services
      .write(
        projectId,
        [{ key: "aiWorkspace.directory", value }],
        services.store.getState().byProject[projectId]?.version ?? null,
      )
      .then(
        (): SaveState => ({ kind: "saved" }),
        (e: unknown): SaveState => ({ kind: "failed", message: failedMessage(e) }),
      )
      .then((state) => {
        onState(state, at);
        return state;
      });
  };
  return (
    <Sub id="settings-ai-workspace" title="AI workspace">
      <Field
        label="Folder"
        hint={`Empty: ${visible(ai.defaultDirectory)}`}
        more="Relative to the project (workspace, docs/ai) or outside it (../ai, ~/ai/project or an absolute path)."
        at={at}
        value={ai.projectDirectory ?? ""}
        onSave={save}
      />
      {services.aiws && <AiwsStatusView projectId={projectId} aiws={services.aiws} />}
    </Sub>
  );
}

/** A backend reason ("it is a hidden folder …") as the start of a sentence. */
const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

type Pending = "create" | "initialize" | "takeOwnership" | "dismiss" | "checkAgain" | null;

function AiwsStatusView({ projectId, aiws }: { projectId: string; aiws: AiwsServices }) {
  const status = useAiwsStatus(aiws, projectId);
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
  const path = status?.path;
  useEffect(() => {
    setReport(null);
    setConfirmTake(false);
    setError(null);
  }, [path]);
  if (!status) return <p className="settings__note">…</p>;

  const run = (what: Exclude<Pending, null>, action: () => Promise<unknown>) => {
    setPending(what);
    setError(null);
    action()
      .catch((e: unknown) => setError(toIpcError(e).message))
      .finally(() => setPending(null));
  };
  const actions = aiwsActions(status);
  const text = STATE_TEXT[status.state];
  const caution = status.caution;
  const busy = pending !== null;
  const dismiss = (previous: string) =>
    run("dismiss", () => aiws.dismissPrevious(projectId, previous));

  return (
    <div className="settings__aiws">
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
        <dd className={`settings__aiws-state settings__aiws-state--${status.state}`} role="status">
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
                ? `${sentence(visible(caution))}. Nothing there is shown or written; choose another folder above.`
                : `${sentence(visible(caution))}. Choose another folder unless you mean it.`}
            </dd>
          </>
        )}
      </dl>
      {status.state === "unconfirmed" && (
        <p className="settings__note">Kodare uses it once you trust this project (Trust, above).</p>
      )}
      {ownerNotes(status).map((n) => (
        <p
          key={n.text}
          className={`settings__note settings__aiws-note settings__aiws-note--${n.tone}`}
        >
          {visible(n.text)}
        </p>
      ))}
      {status.previous && <PreviousLocation status={status} onDismiss={dismiss} busy={busy} />}
      <div className="settings__actions">
        {actions.includes("create") && (
          <button
            type="button"
            disabled={busy}
            onClick={() => run("create", () => aiws.create(projectId, status.path))}
          >
            Create folder
          </button>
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
            Initialize structure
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

/** What Initialize structure did (T-M5-05, AC-M5-10). */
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
    <div className="settings__report" role="region" aria-label="Initialize structure report">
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
