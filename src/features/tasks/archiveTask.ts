import { errorText } from "../../ipc/errors";
import { announce } from "../../ui/announce";
import type { NoticeAction, NoticeLevel } from "../../state/notices";
import type { TasksStore } from "./store";

export type TaskNotify = (text: string, level?: NoticeLevel, action?: NoticeAction) => void;

/** Told with an Undo; rejects with the reason when refused. */
export async function archiveTask(
  tasks: TasksStore,
  projectId: string,
  taskId: string,
  notify?: TaskNotify,
): Promise<void> {
  const { archive } = tasks.getState();
  await archive(projectId, taskId);
  notify?.(`${taskId} archived`, "info", {
    label: "Undo",
    run: () =>
      void archive(projectId, taskId, true).then(
        () => announce(`${taskId} is back`),
        (e: unknown) => notify(`Could not bring back ${taskId}: ${errorText(e)}`),
      ),
  });
}
