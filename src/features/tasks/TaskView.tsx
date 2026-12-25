// Read first: the status, the assignee and the actions take effect at once; the texts are changed
// after Edit (TaskEditForm.tsx). All task text is untrusted: plain fields are text nodes, Markdown
// is rendered inert (DecisionMarkdown).
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { useStore } from "zustand";
import type { DecisionsUnavailable, TaskAssignee, TaskDetail, TaskStatus } from "../../ipc/types";
import {
  COMMENT_MAX,
  STATUS_LABEL,
  taskKey,
  tasksSummaryOf,
  type TaskDetailState,
  type TasksStore,
} from "./store";
import { useAgent } from "../../state/agents";
import { commandKey } from "../../state/platform";
import { returnToRow } from "../../ui/rowFocus";
import { announce } from "../../ui/announce";
import { useAction } from "../../ui/useAction";
import { visible } from "../../text/visible";
import { Button } from "../../ui/common/Button";
import { ChoiceRow } from "../../ui/common/ChoiceRow";
import { ItemLink, LinkedText, type ItemLinks } from "../../ui/common/ItemLink";
import type { MenuItem } from "../../ui/ContextMenu";
import { MenuButton } from "../../ui/MenuButton";
import { isFlag } from "../../state/keptView";
import { useFormText } from "../../ui/useFormText";
import { useKept } from "../../ui/useKept";
import { stampText } from "../../text/stamp";
import { toggleTask } from "../../ui/documents/markdown/tasks";
import { ErrorLine, FolderUnavailable, LoadFailed, Loading } from "../../ui/common/loadStates";
import { BlockForm, forgetReason } from "./BlockForm";
import { DeleteTaskDialog } from "./DeleteTaskDialog";
import { useLinkQuestion } from "../../ui/documents/linkQuestion";
import { useViewFocus } from "../../ui/documents/viewFocus";
import { DecisionMarkdown } from "../../ui/documents/markdown/DecisionMarkdown";
import type { GiveLine } from "../../ui/integration/initDelivery";
import { AskToDo } from "./AskToDo";
import { TaskEditForm } from "./TaskEditForm";
import { Comment, latestEntry, LogLine, TaskLog } from "./TaskLog";
import { taskEdits as pageEdits, type TaskEditsStore } from "./taskEdits";
import { archiveTask, type TaskNotify } from "./archiveTask";
import { copyWithNotice } from "../../ui/notify";

/** In the board's order. */
const STATUSES: { value: TaskStatus; label: string; tone?: string }[] = [
  { value: "todo", label: STATUS_LABEL.todo, tone: "quiet" },
  { value: "in_progress", label: STATUS_LABEL.in_progress, tone: "info" },
  { value: "blocked", label: STATUS_LABEL.blocked, tone: "warning" },
  { value: "in_review", label: STATUS_LABEL.in_review, tone: "review" },
  { value: "done", label: STATUS_LABEL.done, tone: "success" },
];

const assignees = (agent: string): { value: TaskAssignee; label: string; tone?: string }[] => [
  { value: "claude", label: agent },
  { value: "user", label: "You" },
  { value: "none", label: "Nobody", tone: "quiet" },
];

/** A longer description is folded: what comes after it would not be seen. */
const LONG_TEXT = { lines: 18, chars: 1200 };

const isLong = (text: string) =>
  text.length > LONG_TEXT.chars || text.split("\n").length > LONG_TEXT.lines;

const UNFOLLOWED = "Links in the text are not followed";

interface TaskLinks {
  items?: ItemLinks;
  /** Without it no "Next to review". */
  openTask?(taskId: string): void;
  /** http(s) / mailto, in the system browser (asked first, here). */
  openUrl?(url: string): Promise<void>;
  notify?: TaskNotify;
  copy?(text: string): Promise<void>;
  /** Without it no "Ask … to do this". */
  giveLine?: GiveLine;
}

interface StatusChange {
  reason?: string;
  focus?: "status" | "next";
  /** Only once it is saved. */
  saved?(): void;
}

interface TaskViewProps {
  projectId: string;
  taskId: string;
  tasks: TasksStore;
  links?: TaskLinks;
  /** For tests; the page's own by default. */
  edits?: TaskEditsStore;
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

  const question = useLinkQuestion(
    links.openUrl,
    links.notify,
    "Open a link from this task?",
    (url) => url,
  );

  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  useViewFocus(
    detail?.kind === "loaded" ? taskId : null,
    () => root.current?.querySelector<HTMLElement>("[data-describe]") ?? root.current,
  );

  // To the task's row in the Tasks tab, when it shows it.
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Escape" || e.defaultPrevented || question.asking) return;
    if (returnToRow("task", projectId, taskId)) e.preventDefault();
  };

  return (
    <div
      ref={root}
      className="task-doc"
      data-view-place="page"
      role="region"
      aria-label={`Task ${taskId}`}
      aria-describedby={titleId}
      tabIndex={-1}
      onKeyDown={onKeyDown}
    >
      <Body
        state={detail}
        unavailable={unavailable}
        taskId={taskId}
        retry={() => tasks.getState().reloadDetail(projectId, taskId)}
        refresh={() => tasks.getState().refresh(projectId)}
        render={(d, refreshing, error) => (
          <Ready
            projectId={projectId}
            detail={d}
            titleId={titleId}
            refreshing={refreshing}
            loadError={error}
            tasks={tasks}
            edits={edits}
            onExternalLink={question.ask}
            links={links}
            retry={() => tasks.getState().reloadDetail(projectId, taskId)}
          />
        )}
      />
      {question.dialog}
    </div>
  );
}

function Body({
  state,
  unavailable,
  taskId,
  retry,
  refresh,
  render,
}: {
  state: TaskDetailState | undefined;
  unavailable: DecisionsUnavailable | null;
  taskId: string;
  /** Reads the task again. */
  retry(): void;
  /** Reads the folder again. */
  refresh(): void;
  render(detail: TaskDetail, refreshing: boolean, error: string | null): ReactNode;
}) {
  if (state?.kind === "loaded") return render(state.detail, state.refreshing, state.error);
  if (unavailable)
    return (
      <FolderUnavailable
        folder="tasks"
        className="documents__note"
        why={unavailable}
        retry={refresh}
      />
    );
  if (state?.kind === "missing")
    return (
      <p className="documents__note" role="status">
        {taskId} no longer exists, or its file is not valid
      </p>
    );
  if (state?.kind === "error")
    return (
      <LoadFailed className="documents__note" what={taskId} message={state.message} retry={retry} />
    );
  return <Loading className="documents__note" />;
}

function Ready({
  projectId,
  detail,
  titleId,
  refreshing,
  loadError,
  tasks,
  edits,
  onExternalLink,
  links,
  retry,
}: {
  projectId: string;
  detail: TaskDetail;
  titleId: string;
  refreshing: boolean;
  loadError: string | null;
  tasks: TasksStore;
  edits: TaskEditsStore;
  onExternalLink?: (url: string) => void;
  links: TaskLinks;
  retry(): void;
}) {
  const { items, notify } = links;
  const agent = useAgent(projectId);
  const held = useStore(edits, (s) => s.edits[taskKey(projectId, detail.id)] !== undefined);
  const [describing, setDescribing] = useState(
    () => edits.getState().describing === taskKey(projectId, detail.id),
  );
  useEffect(() => {
    if (describing) edits.getState().describeDone();
  }, [describing, edits]);
  const [opened, setOpened] = useState(describing);
  /** Archived: read-only. */
  const locked = detail.archived;
  // Also after a tab switch or a restart: a change that is not saved is never out of sight.
  const editing = !locked && (opened || held);
  const { busy, error, run } = useAction();
  const [asking, setAsking] = useState<"block" | "sendBack" | null>(null);
  /** Approved or sent back in this view: "Next to review" then stands where Approve was. */
  const [reviewed, setReviewed] = useState(false);
  const [left, setLeft] = useFormText(projectId, `view:task:${detail.id}\nsend-back`);
  /** The words are kept, but not shown until they are asked for again. */
  const [putAway, setPutAway] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const editRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);

  // Where the focus goes once what held it is gone.
  const focusNext = useRef<"edit" | "menu" | "status" | "next" | null>(null);
  useEffect(() => {
    const to = focusNext.current;
    if (to === null || deleting) return;
    focusNext.current = null;
    if (to === "next" && nextRef.current) nextRef.current.focus();
    else if (to === "status" || to === "next")
      root.current
        ?.querySelector<HTMLElement>(".task-doc__status [aria-pressed][tabindex='0']")
        ?.focus();
    else (to === "edit" ? editRef : menuRef).current?.focus();
  });

  /** Set in this view, which tells it itself, or told already. */
  const toldStatus = useRef(detail.status);
  useEffect(() => {
    if (toldStatus.current === detail.status) return;
    toldStatus.current = detail.status;
    if (root.current?.contains(document.activeElement))
      announce(`${detail.id} is ${STATUS_LABEL[detail.status]} now`);
  }, [detail.id, detail.status]);

  /** `focus`: what was pressed goes away, once the status is another. */
  const setStatus = (status: TaskStatus, { reason, focus, saved }: StatusChange = {}) => {
    toldStatus.current = status;
    run(
      () => tasks.getState().setStatus(projectId, detail.id, status, reason),
      () => {
        setAsking(null);
        setLeft("");
        forgetReason(projectId, detail.id);
        if (focus) focusNext.current = focus;
        saved?.();
        announce(`${detail.id} is ${STATUS_LABEL[status]} now`);
      },
    );
  };
  const setAssignee = (assignee: TaskAssignee) =>
    run(
      () => tasks.getState().update(projectId, detail.id, detail.sha256, { assignee }),
      () =>
        announce(
          `${detail.id} is assigned to ${assignees(agent.name).find((a) => a.value === assignee)!.label} now`,
        ),
    );
  const sendBack = (text: string) => {
    toldStatus.current = "in_progress";
    run(
      async () => {
        const { queued } = await tasks.getState().sendBack(projectId, detail.id, text);
        if (!queued && agent.abilities.told)
          notify?.(`${detail.id} is sent back, but ${agent.name} was not told: tell it yourself`);
      },
      () => {
        setAsking(null);
        setLeft("");
        setReviewed(true);
        focusNext.current = "next";
        announce(`${detail.id} is sent back`);
      },
    );
  };
  const tick = (line: number) => {
    const doneWhen = toggleTask(detail.doneWhen, line);
    if (doneWhen === null) return;
    run(
      () => tasks.getState().update(projectId, detail.id, detail.sha256, { doneWhen }),
      () => announce("Done when is saved"),
    );
  };

  const menuItems = (): MenuItem[] => [
    ...(links.copy
      ? [
          {
            label: "Copy ID",
            onSelect: () => copyWithNotice(links, detail.id, detail.id),
          },
        ]
      : []),
    ...(!locked && detail.status === "done"
      ? [
          {
            label: "Archive",
            detail: "Archived tasks are read-only",
            onSelect: () => run(() => archiveTask(tasks, projectId, detail.id, notify)),
          },
        ]
      : []),
    ...(!locked
      ? [
          {
            label: "Delete…",
            icon: "remove" as const,
            danger: true,
            onSelect: () => setDeleting(true),
          },
        ]
      : []),
  ];

  const latest = latestEntry(detail);
  const shownAbove =
    (detail.status === "in_review" && !locked) ||
    (detail.blockedReason !== null && latest?.text.includes(detail.blockedReason));
  const boxes = [...detail.doneWhen.matchAll(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s/gm)];
  const ticked = boxes.filter((m) => m[1] !== " ").length;
  const showCount = boxes.length > 0 && (ticked > 0 || detail.status !== "done");
  const text = { onExternalLink, notify, unfollowed: UNFOLLOWED, items };

  return (
    <div ref={root} className="task-doc__body selectable">
      <header className="task-doc__head">
        {/* No text in a span: WebKitGTK gives a screen reader none of one that a flex row makes a box. */}
        <div className="task-doc__bar">
          <div className="task-doc__id">{visible(detail.id)}</div>
          {locked && <div className="state-chip">{STATUS_LABEL[detail.status]}</div>}
          {refreshing && <span className="task-doc__refreshing">Updating…</span>}
          <span className="task-doc__space" />
          {!locked && !editing && (
            <Button ref={editRef} onClick={() => setOpened(true)}>
              Edit
            </Button>
          )}
          {menuItems().length > 0 && (
            <MenuButton
              ref={menuRef}
              kind="icon"
              aria-label={`More for ${detail.id}`}
              title="More"
              menu={`${detail.id} actions`}
              items={menuItems()}
            >
              ⋯
            </MenuButton>
          )}
        </div>
        {!editing && (
          <h2 id={titleId} className="task-doc__title">
            {visible(detail.title) || detail.id}
          </h2>
        )}
      </header>
      {locked && (
        <p className="task-doc__note" role="note">
          Archived — read-only
        </p>
      )}
      {loadError !== null && (
        <LoadFailed
          className="task-doc__note task-doc__note--error"
          what="the latest version"
          message={loadError}
          retry={retry}
        />
      )}

      {!locked && (
        <div className="task-doc__choices">
          <div className="task-doc__status">
            <ChoiceRow
              label="Status"
              options={STATUSES}
              value={detail.status}
              busy={busy}
              choose={(status) => {
                if (status === "in_progress" && detail.status === "in_review")
                  return setAsking("sendBack");
                setAsking(status === "blocked" && detail.status !== "blocked" ? "block" : null);
                if (status !== detail.status && status !== "blocked") setStatus(status);
              }}
            />
          </div>
          <ChoiceRow
            label="Assignee"
            options={assignees(agent.name)}
            value={detail.assignee}
            busy={busy}
            choose={(assignee) => {
              if (assignee !== detail.assignee) setAssignee(assignee);
            }}
          />
          {detail.agent !== null && (
            <p className="task-doc__meta">
              The parallel agent {visible(detail.agent)} has it, in the worktree of that name.
            </p>
          )}
        </div>
      )}
      {asking === "block" && (
        <BlockForm
          projectId={projectId}
          taskId={detail.id}
          className="task-doc__block"
          onBlock={(reason) => setStatus("blocked", { reason, focus: "status" })}
          onCancel={() => {
            setAsking(null);
            focusNext.current = "status";
          }}
        />
      )}
      {error !== null && <ErrorLine>Could not save: {visible(error)}</ErrorLine>}

      {detail.status === "todo" &&
        !locked &&
        detail.assignee !== "user" &&
        agent.abilities.told &&
        links.giveLine && (
          <AskToDo
            key={detail.id}
            agent={agent.name}
            projectId={projectId}
            taskId={detail.id}
            give={(line) => links.giveLine!(projectId, line)}
            notify={notify}
          />
        )}
      {detail.status === "blocked" && (
        <p className="task-doc__note task-doc__note--warning">
          <strong>Blocked:</strong>{" "}
          <LinkedText text={detail.blockedReason || "no reason given"} items={items} />
        </p>
      )}
      {detail.status === "in_review" && !locked && (
        <section className="task-doc__review" aria-label="To review">
          {latest ? (
            <p className="task-doc__done">
              <LogLine projectId={projectId} entry={latest} items={items} />
            </p>
          ) : (
            <p className="task-doc__hint">Nothing is written about what was done.</p>
          )}
          {asking === "sendBack" || (left !== "" && !putAway) ? (
            <SendBack
              taskId={detail.id}
              text={left}
              setText={setLeft}
              asked={asking === "sendBack"}
              busy={busy}
              onSend={sendBack}
              onCancel={() => {
                setAsking(null);
                setPutAway(true);
                focusNext.current = "status";
              }}
            />
          ) : (
            <div className="task-doc__actions">
              <Button
                kind="primary"
                busy={busy}
                onClick={() => setStatus("done", { focus: "next", saved: () => setReviewed(true) })}
              >
                Approve
              </Button>
              <Button onClick={() => setAsking("sendBack")}>Send back…</Button>
            </div>
          )}
        </section>
      )}
      {reviewed && detail.status !== "in_review" && links.openTask && (
        <NextToReview
          ref={nextRef}
          projectId={projectId}
          taskId={detail.id}
          tasks={tasks}
          open={links.openTask}
        />
      )}
      {!editing && !shownAbove && latest && (
        <p className="task-doc__latest" title="The latest in the log">
          <LogLine projectId={projectId} entry={latest} items={items} />
        </p>
      )}

      {editing ? (
        <TaskEditForm
          projectId={projectId}
          detail={detail}
          tasks={tasks}
          edits={edits}
          describe={describing}
          announce={announce}
          notify={notify}
          onClose={() => {
            setDescribing(false);
            setOpened(false);
            focusNext.current = "edit";
          }}
        />
      ) : (
        <>
          <Section title="Description" hidden={detail.description.trim() === ""}>
            <Folded
              key={detail.id}
              projectId={projectId}
              name={`task.${detail.id}.description`}
              long={isLong(detail.description)}
              what="the description"
            >
              <DecisionMarkdown text={detail.description} label="Description" {...text} />
            </Folded>
          </Section>
          <Section
            title="Done when"
            hidden={detail.doneWhen.trim() === ""}
            aside={showCount ? `${ticked} of ${boxes.length}` : undefined}
          >
            <DecisionMarkdown
              text={detail.doneWhen}
              label="Done when"
              {...text}
              onToggleTask={locked ? undefined : tick}
            />
          </Section>
          {(detail.labels.length > 0 || detail.refs.length > 0) && (
            <div className="task-doc__facts">
              {detail.labels.length > 0 && (
                <ul className="task-doc__labels" aria-label="Labels">
                  {detail.labels.map((l, i) => (
                    <li key={`${i}:${l}`} className="tasks__label tag">
                      {visible(l)}
                    </li>
                  ))}
                </ul>
              )}
              {detail.refs.length > 0 && (
                <ul className="task-doc__refs" aria-label="References">
                  {detail.refs.map((r, i) => (
                    <li key={`${i}:${r}`}>
                      <ItemLink name={r} items={items} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      )}

      {detail.sections.map((s, i) => (
        <Section key={i} title={visible(s.heading ?? "Notes")}>
          <DecisionMarkdown text={s.text} {...text} />
        </Section>
      ))}

      <Section title="Log">
        {!locked && (
          <Comment
            projectId={projectId}
            taskId={detail.id}
            onComment={(t) => tasks.getState().comment(projectId, detail.id, t)}
            announce={announce}
          />
        )}
        <TaskLog key={detail.id} projectId={projectId} detail={detail} items={items} />
        <p className="task-doc__meta">
          Created {stampText(detail.createdAt)} by{" "}
          {detail.createdBy === "user" ? "you" : agent.name}
          {" · "}updated {stampText(detail.updatedAt)}
        </p>
      </Section>

      {deleting && (
        <DeleteTaskDialog
          taskId={detail.id}
          title={detail.title}
          onDelete={() => tasks.getState().delete(projectId, detail.id, detail.sha256)}
          onClose={(deleted) => {
            setDeleting(false);
            if (!deleted) focusNext.current = "menu";
          }}
        />
      )}
    </div>
  );
}

/** In the list's order; nothing when no other task is in review. */
function NextToReview({
  ref,
  projectId,
  taskId,
  tasks,
  open,
}: {
  ref: Ref<HTMLButtonElement>;
  projectId: string;
  /** The approved one, which the list may still have in review. */
  taskId: string;
  tasks: TasksStore;
  open(taskId: string): void;
}) {
  const summary = useStore(tasks, (s) => tasksSummaryOf(s, projectId));
  const waiting = summary?.entries.filter((e) => e.status === "in_review" && e.id !== taskId) ?? [];
  const next = waiting[0];
  if (!next) return null;
  return (
    <div className="task-doc__actions">
      <Button
        ref={ref}
        kind="primary"
        title={`Open ${next.id} · ${visible(next.title)}`}
        onClick={() => open(next.id)}
      >
        Next to review ({waiting.length} left)
      </Button>
    </div>
  );
}

function Section({
  title,
  aside,
  hidden = false,
  children,
}: {
  title: string;
  aside?: string;
  hidden?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  if (hidden) return null;
  return (
    <section className="task-doc__section" aria-labelledby={id}>
      <div className="task-doc__section-head">
        <h3 id={id} className="task-doc__heading">
          {title}
        </h3>
        {aside && <div className="task-doc__hint">{aside}</div>}
      </div>
      {children}
    </section>
  );
}

function Folded({
  projectId,
  name,
  long,
  what,
  children,
}: {
  projectId: string;
  name: string;
  long: boolean;
  what: string;
  children: ReactNode;
}) {
  const [all, setAll] = useKept(projectId, name, isFlag, false);
  if (!long) return children;
  return (
    <>
      {/* A link that Tab reaches in the folded part must be seen. */}
      <div
        className={all ? undefined : "task-doc__folded"}
        onFocus={() => {
          if (!all) setAll(true);
        }}
      >
        {children}
      </div>
      <Button className="task-doc__show-all" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? `Show less of ${what}` : `Show all of ${what}`}
      </Button>
    </>
  );
}

function SendBack({
  taskId,
  text,
  setText,
  asked,
  busy,
  onSend,
  onCancel,
}: {
  taskId: string;
  text: string;
  setText(text: string): void;
  /** Just now; else begun words came back with the view, which must not take the focus. */
  asked: boolean;
  busy: boolean;
  onSend(text: string): void;
  onCancel(): void;
}) {
  const area = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (asked) area.current?.focus();
  }, [asked]);
  const send = () => {
    const t = text.trim().replace(/\s*\n\s*/g, " ");
    if (t !== "") onSend(t);
  };
  return (
    <form
      className="task-doc__send-back"
      onSubmit={(e) => {
        e.preventDefault();
        send();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        } else if (e.key === "Enter" && commandKey(e)) {
          e.preventDefault();
          send();
        }
      }}
    >
      <textarea
        ref={area}
        className="task-doc__text"
        aria-label={`What is left to do in ${taskId}?`}
        placeholder="What is left to do?"
        rows={2}
        maxLength={COMMENT_MAX}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="task-doc__actions">
        <Button type="submit" kind="primary" disabled={text.trim() === ""} busy={busy}>
          Send back
        </Button>
        <Button onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
