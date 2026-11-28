// T-M9-00 (F-M4-A-02): one project session, disposed once.
import { describe, expect, it, vi } from "vitest";
import type { DocumentsStoreApi } from "../state/documentsStore";
import { tabView, viewsOf } from "../ui/documents/viewState";
import { createProjectSession } from "./projectSession";

describe("project session", () => {
  it("dispose ends the watch timer, runs cleanups once, drops listeners and forgets the view state", () => {
    vi.useFakeTimers();
    try {
      const s = createProjectSession("ps1", {} as DocumentsStoreApi);
      const fired = vi.fn();
      s.watch.timer = setTimeout(fired, 10);
      const cleanup = vi.fn();
      s.onDispose(cleanup);
      const heard = vi.fn();
      s.folderChanges.add(heard);
      tabView("ps1", "u1").asWritten = true;
      const views = viewsOf("ps1");
      s.dispose();
      s.dispose();
      vi.advanceTimersByTime(20);
      expect(fired).not.toHaveBeenCalled();
      expect(cleanup).toHaveBeenCalledTimes(1);
      s.folderChanges.emit("src");
      expect(heard).not.toHaveBeenCalled();
      expect(s.disposed).toBe(true);
      expect(viewsOf("ps1")).not.toBe(views);
      // A cleanup registered after dispose runs at once.
      const late = vi.fn();
      s.onDispose(late);
      expect(late).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
