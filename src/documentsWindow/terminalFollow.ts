// The Documents window's terminal follows the open document's folder (TASK-000100, DEC-000049): one shell per project
// that `cd`s to the folder of the active document when its prompt is idle. A running command is never interrupted:
// the folder is then offered as a suggestion, which a click types (the same backend checks again).
//
// - Only project files are followed (an AI-workspace file outside the project, an untitled document or a view has no
//   folder here): the backend's path guard keeps the terminal inside the project root.
// - The backend types the `cd` only while the shell is its terminal's foreground program (`documents_terminal_cd`),
//   clearing the command line first. So the page holds back while the user has typed something not yet sent — the
//   unsent-input proxy of Claude Code's prompt (`classifyInput`): any typed byte makes the prompt dirty until an Enter
//   (or Ctrl+C) — and offers the folder instead. A click on the suggestion is the user's own request and is typed
//   even then, as "Open in terminal" is.
// - The suggestion goes when the shell reaches that folder, when another document's folder is wanted, or on dismiss.
//   It is never typed by itself later (a command that ends does not start a `cd` the user did not ask for).
import { createStore, type StoreApi } from "zustand/vanilla";
import { toIpcError } from "../ipc/errors";
import type { TerminalFollow } from "../ipc/types";
import type { Doc } from "../state/documents";
import { classifyInput } from "../terminal/claudeWorklog";

/** How long the active document must stay before the terminal follows (tab restores, quick switching). */
export const FOLLOW_DELAY_MS = 250;

/** The folder (a wire path, "" for the root) the terminal follows for `doc`, or null when it has none here. */
export function folderOf(
  doc: Pick<Doc, "kind" | "path" | "root"> | null | undefined,
): string | null {
  if (!doc || doc.kind !== "file" || doc.path === null || doc.root !== "project") return null;
  const i = doc.path.lastIndexOf("/");
  return i < 0 ? "" : doc.path.slice(0, i);
}

/** A shell directory as reported (relative, "." for the root) in the folders' form ("" for the root). */
export const asFolder = (cwd: string): string => (cwd === "." ? "" : cwd);

/** A folder as a start directory for the shell ("." for the root). */
export const asCwd = (folder: string): string => (folder === "" ? "." : folder);

export interface FollowState {
  /** The folder offered because the shell was busy (or the prompt held unsent text); null when none. */
  suggestion: string | null;
  /** Why it is offered: a command runs, or the command line holds the user's unsent input. */
  reason: "busy" | "unsent";
  /** The suggestion's click is being typed. */
  sending: boolean;
}

export interface FollowServices {
  /** `cd` to `folder` at an idle prompt (the backend checks it in the same call). */
  cd(folder: string): Promise<TerminalFollow>;
  notify(text: string): void;
}

export interface Follower {
  store: StoreApi<FollowState>;
  /** The user's input on its way to the shell. */
  input(data: string): void;
  /** A shell started in `cwd` (as the spawn reported it): an empty prompt. */
  started(cwd: string): void;
  /** The shell exited or is being replaced: nothing to follow until the next start. */
  ended(): void;
  /** The shell's directory as the status poller reports it. */
  cwd(cwd: string): void;
  /** The active document's folder now (null: none to follow). */
  want(folder: string | null): void;
  /** The suggestion was clicked: typed now (the user's own request). */
  accept(): Promise<void>;
  dismiss(): void;
}

export function createFollower(services: FollowServices): Follower {
  const store = createStore<FollowState>()(() => ({
    suggestion: null,
    reason: "busy",
    sending: false,
  }));
  let running = false;
  /** The user typed something since the last Enter: a `cd` would clear it. */
  let dirty = false;
  /** The shell's last known directory (a folder). */
  let here: string | null = null;
  let wanted: string | null = null;
  /** Each want is a generation: a late answer to an older one changes nothing. */
  let generation = 0;

  const suggest = (suggestion: string | null, reason: FollowState["reason"] = "busy") => {
    const s = store.getState();
    if (s.suggestion !== suggestion || (suggestion !== null && s.reason !== reason))
      store.setState({ suggestion, reason, sending: false });
  };
  const refused = (folder: string, e: unknown) =>
    services.notify(
      `The terminal could not follow to ${folder === "" ? "the project folder" : folder}: ${toIpcError(e).message}`,
    );

  const follow = (folder: string) => {
    const gen = ++generation;
    if (!running) return;
    if (folder === here) return suggest(null);
    if (dirty) return suggest(folder, "unsent");
    services.cd(folder).then(
      (outcome) => {
        if (gen !== generation) return;
        if (outcome === "busy") return suggest(folder);
        suggest(null);
        if (outcome === "typed" || outcome === "here") here = folder;
      },
      (e: unknown) => {
        if (gen !== generation) return;
        suggest(null);
        refused(folder, e);
      },
    );
  };

  return {
    store,
    input(data) {
      // Ctrl+C at the end discards the line in every shell; an Enter sends it.
      const kind = classifyInput(data);
      if (kind === "submit" || (kind === "draft" && data.endsWith("\x03"))) dirty = false;
      else if (kind === "draft") dirty = true;
    },
    started(cwd) {
      running = true;
      dirty = false;
      here = asFolder(cwd);
      if (wanted !== null && wanted !== here) follow(wanted);
      else suggest(null);
    },
    ended() {
      running = false;
      generation++;
      suggest(null);
    },
    cwd(cwd) {
      here = asFolder(cwd);
      if (store.getState().suggestion === here) suggest(null);
    },
    want(folder) {
      wanted = folder;
      if (folder === null) {
        generation++;
        return suggest(null);
      }
      follow(folder);
    },
    async accept() {
      const folder = store.getState().suggestion;
      if (folder === null || store.getState().sending || !running) return;
      const gen = ++generation;
      store.setState({ sending: true });
      try {
        const outcome = await services.cd(folder);
        if (gen !== generation) return;
        if (outcome === "busy") {
          store.setState({ sending: false });
          services.notify("A command is running in the terminal; nothing was typed.");
          return;
        }
        if (outcome === "typed" || outcome === "here") {
          here = folder;
          dirty = false;
        }
        suggest(null);
      } catch (e) {
        if (gen !== generation) return;
        store.setState({ sending: false });
        refused(folder, e);
      }
    },
    dismiss() {
      generation++;
      suggest(null);
    },
  };
}
