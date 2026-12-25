// "Take a screenshot" in the menu of the icon beside the clock, or `kodare --screenshot`.
import { toIpcError } from "../../ipc/errors";
import { expectComment } from "./pasted";

interface ScreenshotDeps {
  /** The active project. */
  active(): string | null;
  /** Its path in the project; null: the user said no to the desktop's question. Refused without a project. */
  take(projectId: string | null): Promise<string | null>;
  refresh(projectId: string): void;
  open(projectId: string, path: string): void;
  notify(text: string): void;
}

/** Saved in the project that is active now, and opened there with the cursor in the comment field. */
export function createScreenshots(deps: ScreenshotDeps): () => Promise<void> {
  let taking = false;
  return async () => {
    if (taking) return;
    const projectId = deps.active();
    taking = true;
    try {
      const path = await deps.take(projectId);
      if (path === null || projectId === null) return;
      expectComment(projectId, path);
      deps.refresh(projectId);
      deps.open(projectId, path);
    } catch (e) {
      deps.notify(`Could not take a screenshot: ${toIpcError(e).message}`);
    } finally {
      taking = false;
    }
  };
}
