// A task's document (T-TASK-e; D-200, spec T-TASK-00 "The task document"): the `task:` tab of Documents, like a
// decision's. It reads the shared tasks store only, and while mounted the task is loaded and kept current
// (`watchDetail`): a change Claude Code makes with `kodare-task` shows within the watcher's 2 s.
//
// - The fields — title, status, assignee, labels, references, the blocked reason — are controls. The status changes
//   at once (by hand, logged as `user`; Blocked asks for the reason first); the other fields are edits the user saves
//   (Save, Ctrl+S) or discards. An edit is kept per task outside the view (taskEdits.ts), so it survives switching
//   tabs and the task changing meanwhile: only the touched fields are held, the rest show the task as it is now, and a
//   note says when the task changed since the edit began.
// - Description and Done when are Markdown: shown rendered (sanitised and inert, as decision text: DecisionMarkdown)
//   with Edit to change the text.
// - The log is read-only; a comment is appended to it (as `user`).
// - Archive (a done task) and Delete… (after a confirmation) at the end (TASK-000050). An archived task (read from
//   `tasks/archive/`) shows read-only: no control changes it.
// - Esc returns to the task's row in the Tasks widget or tab (focusReturn.ts, T-UX-01), when one shows it.
//
// All task text is untrusted: plain fields are text nodes with invisible / direction characters made visible, Markdown
// is rendered inert (no raw HTML, no project image or link resolves; http(s) links ask before opening).
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useStore } from "zustand";
import type { TaskAssignee, TaskDetail, TaskLogEntry, TaskStatus } from "../../../ipc/types";
import { toIpcError } from "../../../ipc/errors";
import { STATUS_LABEL, taskKey, type TaskDetailState, type TasksStore } from "../../../state/tasks";
import { returnToTaskRow } from "../../../widgets/tasks/focusReturn";
import { visible } from "../../../widgets/git/visible";
import { DialogButton, DialogCard } from "../../common/DialogCard";
import { DeleteTaskDialog } from "../../../widgets/tasks/DeleteTaskDialog";
import { DecisionMarkdown } from "../decision/DecisionMarkdown";
import { commandKey } from "../../platform";
import {
  changedFields,
  shownForm,
  taskEdits as pageEdits,
  type TaskEditsStore,
  type TaskForm,
} from "./taskEdits";

/** The protocol's limits the form enforces as you type (the backend checks them all). */
export const TITLE_MAX = 200;
const REASON_MAX = 1000;
const COMMENT_MAX = 2000;

/** The statuses in the order the status control lists them. */
const STATUSES: TaskStatus[] = ["todo", "in_progress", "in_review", "blocked", "done"];

const ASSIGNEES: { value: TaskAssignee; label: string }[] = [
  { value: "claude", label: "Claude Code" },
  { value: "user", label: "You" },
  { value: "none", label: "Nobody" },
];

/** What a link in a task's Markdown says when it is not followed. */
const UNFOLLOWED = "Links inside a task's text are not followed.";

/** What the view can open. */
export interface TaskLinks {
  /** Opens an http(s) / mailto URL in the system browser (asked first, here). */
  openUrl?(url: string): Promise<void>;
  notify?(text: string): void;
}

export interface TaskViewProps {
  projectId: string;
  taskId: string;
  tasks: TasksStore;
  links?: TaskLinks;
  /** Where unsaved edits are kept (tests); the page's own by default. */
  edits?: TaskEditsStore;
}

/** A log line as text: "2026-11-29 15:40 claude: started." */
export function logLine(entry: TaskLogEntry): string {
  const head = [entry.at, entry.by && `${entry.by}:`].filter(Boolean).join(" ");
  return head ? `${head} ${entry.text}` : entry.text;
}

/** Why the folder cannot be used, for a task that cannot show. */
function unavailableText(reason: string, detail: string | null): string {
  switch (reason) {
    case "aiWorkspace":
      return "The project's AI workspace cannot be used right now. Settings › Project › AI workspace says why.";
    case "noFolder":
      return "The project's AI workspace has no tasks/ folder yet.";
    default:
      return `The tasks/ folder cannot be read${detail ? `: ${visible(detail)}` : "."}`;
  }
}

export function TaskView({
  projectId,
  taskId,
  tasks,
  links = {},
  edits = pageEdits,
}: TaskViewProps) {
  useEffect(() => tasks.getState().watchDetail(projectId, taskId), [tasks, projectId, taskId]);
  const detail = useStore(tasks, (s) => s.details[taskKey(projectId, taskId)]);
  const project = useStore(tasks, (s) => s.byProject[projectId]);
  const unavailable =
    project?.kind === "ready" && project.summary.unavailable ? project.summary.unavailable : null;

  // An external link asks first, with the URL in full (as a decision's links do, RV-08).
  const [asked, setAsked] = useState<string | null>(null);
  const answer = (open: boolean) => {
    const url = asked;
    setAsked(null);
    if (open && url && links.openUrl)
      links
        .openUrl(url)
        .catch((e: unknown) => links.notify?.(`Could not open the link: ${toIpcError(e).message}`));
  };

  // When the task first shows, the focus goes to the view (so Esc and Tab work from it) — unless the user is typing
  // somewhere else (a restored tab must not take the terminal's focus).
  const root = useRef<HTMLDivElement>(null);
  const focusedFor = useRef<string | null>(null);
  const loaded = detail?.kind === "loaded";
  useEffect(() => {
    const el = root.current;
    if (!loaded || !el || focusedFor.current === taskId) return;
    focusedFor.current = taskId;
    if (typingElsewhere(el)) return;
    el.focus({ preventScroll: true });
  }, [loaded, taskId]);

  // Esc goes back to the task's row in the Tasks widget or tab, when one shows it (T-UX-01).
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || asked !== null) return;
    if (returnToTaskRow(projectId, taskId)) e.preventDefault();
  };

  return (
    <div
      ref={root}
      className="task-doc"
      role="region"
      aria-label={`Task ${taskId}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <Body
        state={detail}
        unavailable={unavailable}
        taskId={taskId}
        retry={() => tasks.getState().reloadDetail(projectId, taskId)}
        render={(d, refreshing, error) => (
          <Ready
            projectId={projectId}
            detail={d}
            refreshing={refreshing}
            loadError={error}
            tasks={tasks}
            edits={edits}
            onExternalLink={links.openUrl ? (url) => setAsked(url) : undefined}
            notify={links.notify}
            retry={() => tasks.getState().reloadDetail(projectId, taskId)}
          />
        )}
      />
      {asked !== null && (
        <DialogCard
          modal
          tone="warning"
          label="Open link"
          title="Open a link from this task?"
          onEscape={() => answer(false)}
          actions={
            <>
              <DialogButton kind="success" onClick={() => answer(true)}>
                Open
              </DialogButton>
              <DialogButton autoFocus onClick={() => answer(false)}>
                Cancel
              </DialogButton>
            </>
          }
        >
          <p>
            This link is in the task&apos;s text. Open <code>{visible(asked)}</code> in your
            browser?
          </p>
        </DialogCard>
      )}
    </div>
  );
}

/** Whether the user is typing outside the view (a text field, an editor, a terminal). */
function typingElsewhere(view: HTMLElement): boolean {
  const a = document.activeElement;
  if (!a || a === document.body || view.contains(a)) return false;
  return (
    a.matches("input, textarea, select, [contenteditable=''], [contenteditable='true']") ||
    a.closest(".xterm, .cm-editor") !== null
  );
}

function Body({
  state,
  unavailable,
  taskId,
  retry,
  render,
}: {
  state: TaskDetailState | undefined;
  unavailable: { reason: string; detail: string | null } | null;
  taskId: string;
  retry(): void;
  render(detail: TaskDetail, refreshing: boolean, error: string | null): ReactNode;
}) {
  if (state?.kind === "loaded") return render(state.detail, state.refreshing, state.error);
  if (unavailable)
    return (
      <p className="documents__note" role="status">
        {unavailableText(unavailable.reason, unavailable.detail)}
      </p>
    );
  if (state?.kind === "missing")
    return (
      <p className="documents__note" role="status">
        {taskId} is not in tasks/ (any more), or its file is not a valid task.
      </p>
    );
  if (state?.kind === "error")
    return (
      <div className="documents__note" role="alert">
        <p>
          Could not read {taskId}: {visible(state.message)}
        </p>
        <DialogButton onClick={retry}>Try again</DialogButton>
      </div>
    );
  return <p className="documents__note">Loading {taskId}…</p>;
}

function Ready({
  projectId,
  detail,
  refreshing,
  loadError,
  tasks,
  edits,
  onExternalLink,
  notify,
  retry,
}: {
  projectId: string;
  detail: TaskDetail;
  refreshing: boolean;
  loadError: string | null;
  tasks: TasksStore;
  edits: TaskEditsStore;
  onExternalLink?: (url: string) => void;
  notify?: (text: string) => void;
  retry(): void;
}) {
  const id = useId();
  const edit = useStore(edits, (s) => s.edits[taskKey(projectId, detail.id)]);
  const form = shownForm(edit, detail);
  const fields = changedFields(edit, detail);
  const dirty = Object.keys(fields).length > 0;
  /** The task changed on disk since the first unsaved change. */
  const changedMeanwhile = edit !== undefined && edit.base !== detail.sha256;
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusError, setStatusError] = useState<string | null>(null);
  /** Blocked was chosen: its reason is asked for before the status changes. */
  const [blocking, setBlocking] = useState(false);
  const [announce, setAnnounce] = useState("");
  const statusRef = useRef<HTMLSelectElement>(null);
  /** Archived (TASK-000050): read-only. */
  const locked = detail.archived;
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const deleteRef = useRef<HTMLButtonElement>(null);
  // Cancel returns to Delete… once the card is gone (while it shows, it keeps the focus).
  const backToDelete = useRef(false);
  useEffect(() => {
    if (deleting || !backToDelete.current) return;
    backToDelete.current = false;
    deleteRef.current?.focus();
  }, [deleting]);

  const archive = () => {
    if (archiving) return;
    setArchiving(true);
    setActionError(null);
    tasks
      .getState()
      .archive(projectId, detail.id)
      .then(
        () => setAnnounce(`${detail.id} archived.`),
        (e: unknown) => setActionError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setArchiving(false));
  };

  const change = (c: Partial<TaskForm>) => {
    setSaveError(null);
    edits.getState().change(projectId, detail, c);
  };

  const save = () => {
    if (!dirty || saving) return;
    if (fields.title !== undefined && fields.title === "") {
      setSaveError("A task needs a title.");
      return;
    }
    setSaving(true);
    setSaveError(null);
    // Checked against the version shown: the untouched fields are the task as it is now.
    tasks
      .getState()
      .update(projectId, detail.id, detail.sha256, fields)
      .then(
        () => {
          edits.getState().discard(projectId, detail.id);
          setAnnounce(`${detail.id} saved.`);
        },
        (e: unknown) => setSaveError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setSaving(false));
  };

  const setStatus = (status: TaskStatus, reason?: string) => {
    setStatusBusy(true);
    setStatusError(null);
    tasks
      .getState()
      .setStatus(projectId, detail.id, status, reason)
      .then(
        () => setAnnounce(`${detail.id} is ${STATUS_LABEL[status]} now.`),
        (e: unknown) => setStatusError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setStatusBusy(false));
  };

  const onFormKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Cmd+S on macOS (TASK-000122).
    if (commandKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      e.stopPropagation();
      save();
    }
  };

  const blocked = detail.status === "blocked";
  return (
    <div className="task-doc__body selectable" onKeyDown={onFormKeyDown}>
      <header className="task-doc__head">
        <span className="task-doc__id">{visible(detail.id)}</span>
        {refreshing && (
          <span className="task-doc__refreshing" role="status">
            Updating…
          </span>
        )}
        <label className="task-doc__title-field">
          <span className="visually-hidden">Title</span>
          <input
            type="text"
            className="task-doc__title"
            value={form.title}
            maxLength={TITLE_MAX}
            readOnly={locked}
            aria-invalid={form.title.trim() === ""}
            onChange={(e) => change({ title: e.target.value.replace(/[\r\n]/g, " ") })}
          />
        </label>
      </header>
      {locked && (
        <p className="task-doc__note" role="note">
          Archived in <code>tasks/{visible(detail.file)}</code>: read-only. For more work on it, add
          a new task that refers to {visible(detail.id)}.
        </p>
      )}
      {loadError !== null && (
        <div className="task-doc__note task-doc__note--error" role="alert">
          <p>Could not read the latest version: {visible(loadError)}</p>
          <DialogButton onClick={retry}>Try again</DialogButton>
        </div>
      )}

      <div className="task-doc__fields" role="group" aria-label="Fields">
        <label className="task-doc__field" htmlFor={`${id}-status`}>
          Status
        </label>
        <div className="task-doc__control">
          <select
            id={`${id}-status`}
            ref={statusRef}
            className={`task-doc__status task-doc__status--${detail.status.replace("_", "-")}`}
            value={blocking ? "blocked" : detail.status}
            disabled={statusBusy || locked}
            aria-describedby={statusError !== null ? `${id}-status-error` : undefined}
            onChange={(e) => {
              const status = e.target.value as TaskStatus;
              if (status === detail.status) return setBlocking(false);
              if (status === "blocked") setBlocking(true);
              else {
                setBlocking(false);
                setStatus(status);
              }
            }}
          >
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABEL[s]}
              </option>
            ))}
          </select>
          {statusError !== null && (
            <p id={`${id}-status-error`} className="task-doc__error" role="alert">
              Could not change the status: {visible(statusError)}
            </p>
          )}
        </div>
        {blocking && (
          <BlockReason
            taskId={detail.id}
            onBlock={(reason) => {
              setBlocking(false);
              setStatus("blocked", reason);
              statusRef.current?.focus();
            }}
            onCancel={() => {
              setBlocking(false);
              statusRef.current?.focus();
            }}
          />
        )}
        {blocked && (
          <>
            <label className="task-doc__field" htmlFor={`${id}-reason`}>
              Blocked because
            </label>
            <div className="task-doc__control">
              <input
                id={`${id}-reason`}
                type="text"
                readOnly={locked}
                value={form.blockedReason}
                maxLength={REASON_MAX}
                onChange={(e) => change({ blockedReason: e.target.value })}
              />
              {detail.blockedFrom && (
                <p className="task-doc__hint">
                  Unblocking returns it to {STATUS_LABEL[detail.blockedFrom]}.
                </p>
              )}
            </div>
          </>
        )}
        <label className="task-doc__field" htmlFor={`${id}-assignee`}>
          Assignee
        </label>
        <div className="task-doc__control">
          <select
            id={`${id}-assignee`}
            disabled={locked}
            value={form.assignee}
            onChange={(e) => change({ assignee: e.target.value as TaskAssignee })}
          >
            {ASSIGNEES.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        <label className="task-doc__field" htmlFor={`${id}-labels`}>
          Labels
        </label>
        <div className="task-doc__control">
          <input
            id={`${id}-labels`}
            type="text"
            readOnly={locked}
            value={form.labels}
            placeholder="bug, ui"
            aria-describedby={`${id}-list-hint`}
            onChange={(e) => change({ labels: e.target.value })}
          />
        </div>
        <label className="task-doc__field" htmlFor={`${id}-refs`}>
          References
        </label>
        <div className="task-doc__control">
          <input
            id={`${id}-refs`}
            type="text"
            readOnly={locked}
            value={form.refs}
            placeholder="BUG-04, T-INV-02"
            aria-describedby={`${id}-list-hint`}
            onChange={(e) => change({ refs: e.target.value })}
          />
          <p id={`${id}-list-hint`} className="task-doc__hint">
            Separate them with commas.
          </p>
        </div>
      </div>

      <MarkdownField
        heading="Description"
        empty="No description."
        value={form.description}
        readOnly={locked}
        onChange={(description) => change({ description })}
        onExternalLink={onExternalLink}
        notify={notify}
      />
      <MarkdownField
        heading="Done when"
        empty="Nothing listed yet."
        value={form.doneWhen}
        readOnly={locked}
        onChange={(doneWhen) => change({ doneWhen })}
        onExternalLink={onExternalLink}
        notify={notify}
      />

      {(dirty || saveError !== null) && (
        <div className="task-doc__save" role="group" aria-label="Unsaved changes">
          {changedMeanwhile && (
            <p className="task-doc__note task-doc__note--warning" role="status">
              {detail.id} changed in its file since you began editing (Claude Code or another
              window). The fields you did not touch show the new version; Save keeps it and changes
              only yours.
            </p>
          )}
          {saveError !== null && (
            <p className="task-doc__error" role="alert">
              Could not save: {visible(saveError)}
            </p>
          )}
          <div className="task-doc__actions">
            <DialogButton kind="accent" onClick={save} disabled={!dirty || saving}>
              {saving ? "Saving…" : "Save"}
            </DialogButton>
            <DialogButton
              onClick={() => {
                setSaveError(null);
                edits.getState().discard(projectId, detail.id);
              }}
              disabled={saving}
            >
              Discard changes
            </DialogButton>
            <span className="task-doc__hint">Ctrl+S saves.</span>
          </div>
        </div>
      )}

      {detail.sections.map((s, i) => (
        <section key={i} className="task-doc__section" aria-label={s.heading ?? "Notes"}>
          <h2 className="task-doc__heading">{visible(s.heading ?? "Notes")}</h2>
          <DecisionMarkdown
            text={s.text}
            onExternalLink={onExternalLink}
            notify={notify}
            unfollowed={UNFOLLOWED}
          />
        </section>
      ))}

      <section className="task-doc__section" aria-labelledby={`${id}-log`}>
        <h2 id={`${id}-log`} className="task-doc__heading">
          Log
        </h2>
        {detail.log.length > 0 ? (
          <ol className="task-doc__log">
            {detail.log.map((entry, i) => (
              <li key={i}>
                {entry.at && <span className="task-doc__log-at">{visible(entry.at)}</span>}{" "}
                {entry.by && (
                  <span
                    className={`task-doc__log-by task-doc__log-by--${entry.by === "user" ? "user" : "other"}`}
                  >
                    {visible(entry.by)}:
                  </span>
                )}{" "}
                {visible(entry.text)}
              </li>
            ))}
          </ol>
        ) : (
          <p className="task-doc__hint">Nothing logged yet.</p>
        )}
        {!locked && (
          <Comment
            onComment={(text) => tasks.getState().comment(projectId, detail.id, text)}
            announce={setAnnounce}
          />
        )}
      </section>

      {!locked && (
        <section className="task-doc__section" aria-label="Archive or delete">
          <div className="task-doc__actions">
            {detail.status === "done" && (
              <DialogButton onClick={archive} disabled={archiving}>
                {archiving ? "Archiving…" : "Archive"}
              </DialogButton>
            )}
            <DialogButton ref={deleteRef} kind="danger" onClick={() => setDeleting(true)}>
              Delete…
            </DialogButton>
            <span className="task-doc__hint">
              {detail.status === "done"
                ? "Archive moves it to tasks/archive/ (read-only); Kodare also does that by itself after the days set in Settings › Global › Decisions and tasks."
                : "A done task can be archived."}
            </span>
          </div>
          {actionError !== null && (
            <p className="task-doc__error" role="alert">
              Could not archive: {visible(actionError)}
            </p>
          )}
        </section>
      )}
      {deleting && (
        <DeleteTaskDialog
          taskId={detail.id}
          title={detail.title}
          done={detail.status === "done"}
          onDelete={() => tasks.getState().delete(projectId, detail.id, detail.sha256)}
          onClose={(deleted) => {
            setDeleting(false);
            if (!deleted) backToDelete.current = true;
          }}
        />
      )}

      <p className="task-doc__meta">
        Created {visible(detail.createdAt)} by {detail.createdBy === "user" ? "you" : "Claude Code"}
        {" · "}updated {visible(detail.updatedAt)}
        {" · "}
        <code>tasks/{visible(detail.file)}</code>
      </p>
      <p className="visually-hidden" role="status" aria-live="polite">
        {announce}
      </p>
    </div>
  );
}

/** A Markdown field: rendered (sanitised, inert), with Edit to change its text. */
function MarkdownField({
  heading,
  empty,
  value,
  readOnly = false,
  onChange,
  onExternalLink,
  notify,
}: {
  heading: string;
  empty: string;
  value: string;
  /** No Edit (an archived task). */
  readOnly?: boolean;
  onChange(value: string): void;
  onExternalLink?: (url: string) => void;
  notify?: (text: string) => void;
}) {
  const id = useId();
  const [editing, setEditing] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const focusArea = useRef(false);
  useEffect(() => {
    if (editing && focusArea.current) {
      focusArea.current = false;
      area.current?.focus();
    }
  }, [editing]);
  return (
    <section className="task-doc__section" aria-labelledby={`${id}-h`}>
      <div className="task-doc__section-head">
        <h2 id={`${id}-h`} className="task-doc__heading">
          {heading}
        </h2>
        {!readOnly && (
          <button
            ref={toggle}
            type="button"
            className="task-doc__toggle"
            aria-pressed={editing}
            onClick={() => {
              focusArea.current = !editing;
              setEditing((e) => !e);
            }}
          >
            {editing ? "Preview" : "Edit"}
          </button>
        )}
      </div>
      {editing && !readOnly ? (
        <textarea
          ref={area}
          className="task-doc__text"
          aria-labelledby={`${id}-h`}
          value={value}
          rows={Math.min(20, Math.max(4, value.split("\n").length + 1))}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            // Esc leaves the text for the Edit button (the task's own Esc then goes back to its row).
            if (e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
              toggle.current?.focus();
            }
          }}
        />
      ) : value.trim() === "" ? (
        <p className="task-doc__hint">{empty}</p>
      ) : (
        <DecisionMarkdown
          text={value}
          label={heading}
          onExternalLink={onExternalLink}
          notify={notify}
          unfollowed={UNFOLLOWED}
        />
      )}
    </section>
  );
}

/** The blocked reason, asked for before the status becomes Blocked (Enter blocks, Esc cancels). */
function BlockReason({
  taskId,
  onBlock,
  onCancel,
}: {
  taskId: string;
  onBlock(reason: string): void;
  onCancel(): void;
}) {
  const [reason, setReason] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <form
      className="task-doc__block"
      onSubmit={(e) => {
        e.preventDefault();
        if (reason.trim() !== "") onBlock(reason.trim());
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label={`Why is ${taskId} blocked?`}
        placeholder="Why is it blocked?"
        maxLength={REASON_MAX}
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <DialogButton type="submit" kind="accent" disabled={reason.trim() === ""}>
        Block
      </DialogButton>
      <DialogButton onClick={onCancel}>Cancel</DialogButton>
    </form>
  );
}

/** The comment box under the log: appended as `user` (Ctrl+Enter or the button). */
function Comment({
  onComment,
  announce,
}: {
  onComment(text: string): Promise<unknown>;
  announce(text: string): void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = () => {
    const t = text.trim();
    if (t === "" || busy) return;
    setBusy(true);
    setError(null);
    onComment(t.replace(/\s*\n\s*/g, " "))
      .then(
        () => {
          setText("");
          announce("Comment added to the log.");
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setBusy(false));
  };
  return (
    <form
      className="task-doc__comment"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor={`${id}-c`} className="task-doc__field">
        Comment
      </label>
      <textarea
        id={`${id}-c`}
        className="task-doc__text"
        rows={2}
        maxLength={COMMENT_MAX}
        placeholder="Add a line to the log (Ctrl+Enter)"
        value={text}
        aria-invalid={error !== null}
        aria-describedby={error !== null ? `${id}-e` : undefined}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && commandKey(e)) {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="task-doc__actions">
        <DialogButton type="submit" disabled={busy || text.trim() === ""}>
          {busy ? "Adding…" : "Add comment"}
        </DialogButton>
      </div>
      {error !== null && (
        <p id={`${id}-e`} className="task-doc__error" role="alert">
          Could not add the comment: {visible(error)}
        </p>
      )}
    </form>
  );
}
