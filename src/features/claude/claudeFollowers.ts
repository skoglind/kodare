import type { Ipc } from "../../ipc/commands";
import { createClaudeWaiting, linkClaudeWaiting } from "../../state/claudeWaiting";
import { createListeners } from "../../state/listeners";
import type { NoticeAction, NoticeLevel } from "../../state/notices";
import type { ProjectStoreApi } from "../../state/projectStore";
import type { ClaudeSave } from "../../state/closeFlow";
import { createClaudeInput } from "../../terminal/claudeInput";
import { createStatusPoller } from "../../terminal/statusPoller";
import { createFollowing } from "./following";

interface ClaudeFollowersDeps {
  ipc: Ipc;
  store: ProjectStoreApi;
  notify(text: string, level: NoticeLevel, action?: NoticeAction): void;
}

/** What is known of the open projects' Claude Code, from their terminals and from what Rust does by itself for them. */
export function followClaude({ ipc, store, notify }: ClaudeFollowersDeps) {
  const terminalStatus = createStatusPoller(ipc);
  const claudeWaiting = createClaudeWaiting({
    isActive: (id) => store.getState().activeId === id,
  });
  linkClaudeWaiting(claudeWaiting, store);
  /** The project whose Claude Code stands otherwise now. */
  const changes = createListeners<string>();

  const claudeInput = createClaudeInput({
    give: (sessionId, name, line, kind) => ipc.ptyGive(sessionId, name, line, kind),
    callOff: (name) => ipc.ptyCallOff(name),
    changed: (projectId) => {
      sayWaits(projectId);
      claudeWaiting.getState().runs(projectId, claudeInput.upperState(projectId));
      changes.emit(projectId);
    },
  });
  const following = createFollowing({
    store,
    listen: (on) => ipc.followersListen(on),
    cancelUntold: (id, undo) => ipc.followersCancel(id, undo),
    goOn: (id) => ipc.followersGoOn(id),
    ignoreUsage: (id, on) => ipc.usageControlIgnore(id, on),
    cancelHeld: (id) => ipc.usageControlCancel(id),
    notify,
    changed(id) {
      sayWaits(id);
      changes.emit(id);
    },
  });

  const sayWaits = (projectId: string) => {
    const hook = claudeInput.hookStatus(projectId);
    const shown = following.of(projectId);
    // Rust has not looked at this stop yet: it may go on by itself.
    if (hook?.state === "idle" && (!shown || shown.stop !== hook.at)) return;
    // What a pause does is no news: Claude Code does not "wait for you" again after it. Its questions are.
    const waits = claudeWaiting.getState();
    const asks = hook?.state === "asking" || waits.byProject[projectId]?.kind === "asking";
    if (!asks && shown?.pausing) return;
    waits.report(projectId, hook, claudeInput.answered(projectId), shown?.goesOn);
  };

  /** Null: none of them has a Claude Code with something to save. */
  const saveBeforeClose = (projectIds: readonly string[]) =>
    new Promise<ClaudeSave | null>((begun, failed) => {
      const release = claudeInput.hold(projectIds);
      let saved: (projectId: string) => void = () => undefined;
      const done = ipc
        .followersSave(projectIds, (event) => {
          if (event.kind === "saved") return saved(event.id);
          begun({
            projectIds: event.ids,
            done,
            onSaved: (listener) => (saved = listener),
            stop: () => void ipc.followersSaveStop().catch(() => undefined),
          });
        })
        .finally(release);
      done.then(() => begun(null), failed);
    });

  return {
    terminalStatus,
    claudeWaiting,
    claudeInput,
    saveBeforeClose,
    ...following,
    subscribe: changes.add,
  };
}
