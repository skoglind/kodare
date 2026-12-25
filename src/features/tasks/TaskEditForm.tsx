// The texts of a task as one form. The edits are kept outside it (taskEdits.ts), so they survive a
// tab switch; the fields nobody touched follow the file.
import { useEffect, useId, useRef, type KeyboardEvent } from "react";
import { useStore } from "zustand";
import type { TaskDetail } from "../../ipc/types";
import { commandKey } from "../../state/platform";
import { keyText } from "../../state/shortcuts";
import { Button } from "../../ui/common/Button";
import { useAction } from "../../ui/useAction";
import { visible } from "../../text/visible";
import { typingElsewhere } from "../../ui/documents/linkQuestion";
import { REASON_MAX, TITLE_MAX, taskKey, type TasksStore } from "./store";
import {
  changedFields,
  conflictingFields,
  FIELD,
  formOf,
  shownForm,
  type TaskEditsStore,
  type TaskForm,
} from "./taskEdits";
import type { TaskNotify } from "./archiveTask";
import { ErrorLine } from "../../ui/common/loadStates";

export function TaskEditForm({
  projectId,
  detail,
  tasks,
  edits,
  describe = false,
  announce,
  notify,
  onClose,
}: {
  projectId: string;
  detail: TaskDetail;
  tasks: TasksStore;
  edits: TaskEditsStore;
  /** The focus starts in the description, not in the title. */
  describe?: boolean;
  announce(text: string): void;
  notify?: TaskNotify;
  /** Saved, or given up. */
  onClose(): void;
}) {
  const id = useId();
  const edit = useStore(edits, (s) => s.edits[taskKey(projectId, detail.id)]);
  const form = shownForm(edit, detail);
  const fields = changedFields(edit, detail);
  const dirty = Object.keys(fields).length > 0;
  const conflicts = conflictingFields(edit, detail);
  const { busy, error, setError, run } = useAction();
  const title = useRef<HTMLInputElement>(null);
  const description = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    // A tab that comes back with edits must not take the focus from where the user types.
    const first = describe ? description.current : title.current;
    if (first && !typingElsewhere(first)) first.focus();
    // Where it starts, once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const change = (c: Partial<TaskForm>) => {
    setError(null);
    edits.getState().change(projectId, detail, c);
  };
  const save = () => {
    if (busy) return;
    if (!dirty) return giveUp();
    if (fields.title === "") {
      setError("A task needs a title.");
      title.current?.focus();
      return;
    }
    run(
      // Checked against the version shown: the untouched fields are the task as it is now.
      () => tasks.getState().update(projectId, detail.id, detail.sha256, fields),
      (saved) => {
        edits.getState().saved(projectId, detail.id, fields, saved);
        announce(`${detail.id} saved`);
        onClose();
      },
    );
  };
  const giveUp = () => {
    if (busy) return;
    const { [detail.id]: mine } = edits.getState().keep(projectId);
    edits.getState().discard(projectId, detail.id);
    if (dirty && mine)
      notify?.(`Your changes to ${detail.id} are discarded`, "info", {
        label: "Undo",
        run: () => edits.getState().restore(projectId, { [detail.id]: mine }),
      });
    onClose();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLFormElement>) => {
    // Cmd+S on macOS.
    if (commandKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      e.stopPropagation();
      save();
    } else if (e.key === "Escape" && !dirty) {
      e.preventDefault();
      e.stopPropagation();
      giveUp();
    }
  };

  const inFile = (key: keyof TaskForm) => {
    if (!conflicts.includes(key)) return null;
    const theirs = formOf(detail)[key];
    const mine = form[key];
    const name = FIELD[key].name;
    return (
      <div
        className="task-doc__note task-doc__note--warning"
        role="group"
        aria-label={`${name} in the file`}
      >
        <p>In the file now:</p>
        <pre className="task-doc__theirs">{visible(theirs) || "(empty)"}</pre>
        <Button
          busy={busy}
          aria-label={`Use this: the file's ${name}`}
          onClick={() => {
            change({ [key]: theirs });
            notify?.(`${name}: the file's text is used`, "info", {
              label: "Undo",
              run: () => edits.getState().change(projectId, detail, { [key]: mine }),
            });
          }}
        >
          Use this
        </Button>
      </div>
    );
  };
  const line = (key: "labels" | "refs" | "blockedReason", hint?: string) => (
    <>
      <label className="task-doc__field" htmlFor={`${id}-${key}`}>
        {FIELD[key].name}
      </label>
      <input
        id={`${id}-${key}`}
        type="text"
        value={form[key]}
        maxLength={key === "blockedReason" ? REASON_MAX : undefined}
        aria-describedby={hint ? `${id}-${key}-hint` : undefined}
        onChange={(e) => change({ [key]: e.target.value })}
      />
      {hint && (
        <p id={`${id}-${key}-hint`} className="task-doc__hint">
          {hint}
        </p>
      )}
      {inFile(key)}
    </>
  );
  const text = (key: "description" | "doneWhen") => (
    <>
      <label className="task-doc__field" htmlFor={`${id}-${key}`}>
        {FIELD[key].name}
      </label>
      <textarea
        id={`${id}-${key}`}
        ref={key === "description" ? description : undefined}
        data-describe={describe && key === "description" ? "" : undefined}
        className="task-doc__text"
        value={form[key]}
        rows={Math.min(20, Math.max(4, form[key].split("\n").length + 1))}
        onChange={(e) => change({ [key]: e.target.value })}
      />
      {inFile(key)}
    </>
  );

  return (
    <form
      className="task-doc__form"
      aria-label={`Edit ${detail.id}`}
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
      onKeyDown={onKeyDown}
    >
      <label className="task-doc__field" htmlFor={`${id}-title`}>
        {FIELD.title.name}
      </label>
      <input
        ref={title}
        id={`${id}-title`}
        type="text"
        value={form.title}
        maxLength={TITLE_MAX}
        aria-invalid={form.title.trim() === ""}
        onChange={(e) => change({ title: e.target.value.replace(/[\r\n]/g, " ") })}
      />
      {inFile("title")}
      {detail.status === "blocked" && line("blockedReason")}
      {text("description")}
      {text("doneWhen")}
      {line("labels", "Separated by commas, such as bug, ui")}
      {line("refs", "Separated by commas, such as TASK-000001, DEC-000001")}

      <div className="task-doc__save">
        {conflicts.length > 0 && (
          <p className="task-doc__note task-doc__note--warning" role="status">
            {conflicts.map((k) => FIELD[k].name).join(", ")} changed in the file too; Save replaces
            that text with yours.
          </p>
        )}
        {error !== null && <ErrorLine>Could not save: {visible(error)}</ErrorLine>}
        <div className="task-doc__actions">
          <Button type="submit" kind="primary" title={keyText("Save (Mod+S)")} busy={busy}>
            {busy ? "Saving…" : "Save"}
          </Button>
          <Button busy={busy} onClick={giveUp}>
            {dirty ? "Discard changes" : "Cancel"}
          </Button>
        </div>
      </div>
    </form>
  );
}
