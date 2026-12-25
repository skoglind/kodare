// What can be done with a task in a list: the same menu, keys and questions in the Tasks tab and on the board.
import {
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { errorText } from "../../ipc/errors";
import type { TaskEntry, TaskPosition, TaskStatus } from "../../ipc/types";
import { announce } from "../../ui/announce";
import { ContextMenu, isMenuKey, type MenuItem } from "../../ui/ContextMenu";
import { copyWithNotice } from "../../ui/notify";
import { neighbours } from "../../ui/useHeldRow";
import { archiveTask, type TaskNotify } from "./archiveTask";
import { BlockForm, forgetReason } from "./BlockForm";
import { DeleteTaskDialog } from "./DeleteTaskDialog";
import { nextStatus, STATUS_LABEL, STATUS_ORDER, type TasksStore } from "./store";

interface Menu {
  x: number;
  y: number;
  entry: TaskEntry;
}

interface TaskActionsOptions {
  projectId: string;
  tasks: TasksStore;
  /** The backlog as shown. */
  todoIds: readonly string[];
  /** Read only. */
  archivedIds?: readonly string[];
  /** Every row as shown. */
  order: readonly string[];
  open(taskId: string): void;
  /** False while the row does not show. */
  focusRow(taskId: string): boolean;
  setCurrent(taskId: string): void;
  notify?: TaskNotify;
  copy?(text: string): Promise<void>;
  /** Alt+Left and Alt+Right set the status beside. */
  columns?: boolean;
  /** Takes the focus when the last row is deleted. */
  none?(): void;
}

export interface TaskActions {
  /** A task whose row is focused once it shows (a keyboard move re-orders the rows). */
  refocus: RefObject<string | null>;
  move(taskId: string, position: TaskPosition, keyboard: boolean): void;
  /** Blocked asks for the reason first. `index`: the place in Todo. */
  setStatus(entry: TaskEntry, status: TaskStatus, index?: number | null): void;
  openMenu(entry: TaskEntry, x: number, y: number): void;
  /** The menu key and the moves; true when the key was handled. */
  onKeyDown(e: KeyboardEvent<HTMLElement>, entry: TaskEntry): boolean;
  /** Below the row of a task that is to be blocked. */
  blockForm(entry: TaskEntry): ReactNode;
  /** The menu and the question before a delete. */
  overlays: ReactNode;
}

export function useTaskActions(o: TaskActionsOptions): TaskActions {
  const { projectId, tasks, todoIds, notify } = o;
  const refocus = useRef<string | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [blocking, setBlocking] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TaskEntry | null>(null);

  useLayoutEffect(() => {
    const id = refocus.current;
    if (id !== null && o.focusRow(id)) refocus.current = null;
  });

  const fail = (what: string) => (e: unknown) => notify?.(`${what}: ${errorText(e)}`);

  const move = (taskId: string, position: TaskPosition, keyboard: boolean) => {
    if (keyboard) refocus.current = taskId;
    tasks
      .getState()
      .reorder(projectId, taskId, position)
      .then(() => {
        const last = todoIds.length;
        const at = { top: 1, bottom: last, todo: "index" in position ? position.index + 1 : 0 };
        if (keyboard) announce(`${taskId} is ${at[position.to]} of ${last}`);
      })
      .catch(fail(`Could not move ${taskId}`));
  };
  /** One place in Todo. */
  const step = (entry: TaskEntry, by: -1 | 1) => {
    const at = todoIds.indexOf(entry.id);
    const to = at + by;
    if (at < 0) return;
    if (to < 0 || to >= todoIds.length)
      return announce(`${entry.id} is already ${by < 0 ? "first" : "last"}`);
    move(entry.id, { to: "todo", index: to }, true);
  };
  const writeStatus = (
    entry: TaskEntry,
    status: TaskStatus,
    reason?: string,
    index?: number | null,
  ): Promise<boolean> =>
    tasks
      .getState()
      .setStatus(projectId, entry.id, status, reason)
      .then(
        () => {
          announce(`${entry.id} is now ${STATUS_LABEL[status]}`);
          // Else it keeps its place in the backlog's order.
          if (index != null) move(entry.id, { to: "todo", index }, false);
          return true;
        },
        (e: unknown) => {
          fail(`Could not set ${entry.id} to ${STATUS_LABEL[status]}`)(e);
          return false;
        },
      );
  const setStatus = (entry: TaskEntry, status: TaskStatus, index?: number | null) => {
    if (status === entry.status) return;
    if (status === "blocked") setBlocking(entry.id);
    else void writeStatus(entry, status, undefined, index);
  };

  const menuItems = (entry: TaskEntry): MenuItem[] => {
    const items: MenuItem[] = [{ label: "Open", onSelect: () => o.open(entry.id) }];
    const copy = o.copy;
    const copyId: MenuItem[] = copy
      ? [
          {
            label: "Copy ID",
            onSelect: () => copyWithNotice({ copy, notify }, entry.id, entry.id),
          },
        ]
      : [];
    if (o.archivedIds?.includes(entry.id)) return [...items, ...copyId];
    const at = todoIds.indexOf(entry.id);
    if (at >= 0) {
      const last = todoIds.length - 1;
      items.push(
        {
          label: "Move to top",
          hint: "Alt+Home",
          disabled: at === 0,
          onSelect: () => move(entry.id, { to: "top" }, true),
        },
        { label: "Move up", hint: "Alt+↑", disabled: at === 0, onSelect: () => step(entry, -1) },
        {
          label: "Move down",
          hint: "Alt+↓",
          disabled: at === last,
          onSelect: () => step(entry, 1),
        },
        {
          label: "Move to bottom",
          hint: "Alt+End",
          disabled: at === last,
          onSelect: () => move(entry.id, { to: "bottom" }, true),
        },
      );
    }
    for (const status of STATUS_ORDER) {
      if (status === entry.status) continue;
      const beside = (by: -1 | 1) => o.columns && nextStatus(entry.status, by) === status;
      items.push({
        label: `Set to ${STATUS_LABEL[status]}${status === "blocked" ? "…" : ""}`,
        hint: beside(-1) ? "Alt+←" : beside(1) ? "Alt+→" : undefined,
        onSelect: () => {
          if (o.columns) refocus.current = entry.id;
          setStatus(entry, status);
        },
      });
    }
    if (entry.status === "done")
      items.push({
        label: "Archive",
        onSelect: () =>
          void archiveTask(tasks, projectId, entry.id, notify).catch(
            fail(`Could not archive ${entry.id}`),
          ),
      });
    items.push(...copyId, {
      label: "Delete…",
      icon: "remove",
      danger: true,
      onSelect: () => {
        // The menu (closed first) asked for its row back: the card takes the focus instead.
        refocus.current = null;
        setDeleting(entry);
      },
    });
    return items;
  };

  const openMenu = (entry: TaskEntry, x: number, y: number) => {
    o.setCurrent(entry.id);
    setMenu({ x, y, entry });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLElement>, entry: TaskEntry): boolean => {
    if (isMenuKey(e)) {
      e.preventDefault();
      const r = e.currentTarget.getBoundingClientRect();
      openMenu(entry, r.left + 8, r.bottom);
      return true;
    }
    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return false;
    if (o.columns && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      const status = nextStatus(entry.status, e.key === "ArrowLeft" ? -1 : 1);
      if (status) {
        refocus.current = entry.id;
        setStatus(entry, status);
      }
    } else if (!todoIds.includes(entry.id)) return false;
    else if (e.key === "ArrowUp") step(entry, -1);
    else if (e.key === "ArrowDown") step(entry, 1);
    else if (e.key === "Home") move(entry.id, { to: "top" }, true);
    else if (e.key === "End") move(entry.id, { to: "bottom" }, true);
    else return false;
    e.preventDefault();
    e.stopPropagation();
    return true;
  };

  const blockForm = (entry: TaskEntry) => {
    if (blocking !== entry.id) return null;
    const close = () => {
      setBlocking(null);
      refocus.current = entry.id;
    };
    return (
      <BlockForm
        projectId={projectId}
        taskId={entry.id}
        className="tasks__block"
        onBlock={async (reason) => {
          if (!(await writeStatus(entry, "blocked", reason))) return;
          forgetReason(projectId, entry.id);
          close();
        }}
        onCancel={close}
      />
    );
  };

  const overlays = (
    <>
      {deleting && (
        <DeleteTaskDialog
          taskId={deleting.id}
          title={deleting.title}
          onDelete={() => tasks.getState().delete(projectId, deleting.id, deleting.sha256)}
          onClose={(deleted) => {
            const id = deleting.id;
            setDeleting(null);
            if (!deleted) {
              refocus.current = id;
              return;
            }
            announce(`${id} deleted`);
            refocus.current = neighbours(o.order, id)[0] ?? null;
            if (refocus.current === null) o.none?.();
          }}
        />
      )}
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={`${menu.entry.id} actions`}
          items={menuItems(menu.entry)}
          // `refocus` finds the row, which may have been made anew.
          back={null}
          onClose={() => {
            setMenu(null);
            refocus.current ??= menu.entry.id;
          }}
        />
      )}
    </>
  );

  return {
    refocus,
    move,
    setStatus,
    openMenu,
    onKeyDown,
    blockForm,
    overlays,
  };
}
