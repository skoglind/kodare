// The Documents window's terminal pane (TASK-000100, DEC-000049): below the editor, a shell per project that follows
// the open document's folder (terminalFollow.ts).
//
// - The same xterm.js pane as the main window's terminals (TerminalPane) over the window's own commands
//   (`documents_terminal_*`): they reach only this window's sessions. A project's shell starts the first time its pane
//   is shown, in the active document's folder, and keeps running while the pane is hidden or another project is
//   shown; it ends with the window (or its page reloading) and with the project.
// - Shown or hidden with the header's Terminal button or `documentsTerminal` (Ctrl+J by default); its edge is a
//   splitter, and both are kept in app.json (`documentsTerminal`). "Zoom" in its menu gives it the whole window.
// - Links in its output open on Ctrl+click as in the main window's terminals (TASK-000117, T-INV-58): web addresses
//   through `open_url`, project files in this window's Documents (or the panel, where the document is open).
// - A start the terminal gate refuses (T-INV-11; a folder Kodare has not opened before) shows a bar that brings the
//   main window forward on that project, where the gate is answered — not answered here (TASK-000117): this window
//   cannot trust a project or start its terminals, and the main window keeps the gate's state. "Try again" starts
//   the shell once it is answered.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../ipc/errors";
import type { InboxProject, SessionStatus } from "../ipc/types";
import * as D from "../state/documents";
import type { StatusPoller } from "../terminal/statusPoller";
import { TerminalPane, type TerminalIpc, type TerminalLinks } from "../terminal/TerminalPane";
import { Splitter } from "../ui/Splitter";
import { visible as visibleText } from "../widgets/git/visible";
import { terminalInput } from "../ui/focusReturn";
import type { DocumentsWindowApp, DocumentsWindowIpc } from "./bootstrapDocumentsWindow";
import { asCwd, createFollower, folderOf, FOLLOW_DELAY_MS, type Follower } from "./terminalFollow";
import { TERMINAL_SPLIT_DEFAULT } from "./windowState";

/** The pane's title (its header and its context menu). */
export const TERMINAL_TITLE = "Terminal";

/**
 * The main window's terminal commands as TerminalPane calls them, over the Documents window's own: `ptySpawn` starts
 * this window's shell of `projectId` (the role is not used), the user's input is told to `follower` on its way.
 * `gated` hears whether the last start was refused by the terminal gate (TASK-000117).
 */
export function documentsTerminalIpc(
  ipc: DocumentsWindowIpc,
  follower: Follower,
  gated: (refused: boolean) => void = () => undefined,
): TerminalIpc & { ptyStatus(ids: string[]): Promise<SessionStatus[]> } {
  const refuse = () => Promise.reject(new Error("not available in the Documents window"));
  return {
    ptySpawn: (id, _role, cwd, cols, rows, handlers) => {
      follower.ended();
      return ipc
        .documentsTerminalSpawn(id, cwd, cols, rows, {
          onData: handlers.onData,
          onExit: (info) => {
            follower.ended();
            handlers.onExit(info);
          },
        })
        .then(
          (r) => {
            gated(false);
            follower.started(r.cwd);
            return r;
          },
          (e: unknown) => {
            gated(toIpcError(e).kind === "Gated");
            throw e;
          },
        );
    },
    ptyWrite: (sessionId, data) => {
      follower.input(data);
      return ipc.documentsTerminalWrite(sessionId, data);
    },
    ptyWriteBinary: (sessionId, data) => ipc.documentsTerminalWriteBinary(sessionId, data),
    ptyResize: (sessionId, cols, rows) => ipc.documentsTerminalResize(sessionId, cols, rows),
    ptyKill: (sessionId) => ipc.documentsTerminalKill(sessionId),
    ptyCwd: (_id, sessionId) =>
      ipc.documentsTerminalStatus([sessionId]).then((list) => list[0]?.cwd ?? null),
    ptyAck: (sessionId, bytes) => ipc.documentsTerminalAck(sessionId, bytes),
    ptyStatus: (ids) => ipc.documentsTerminalStatus(ids),
    clipboardRead: (which) => ipc.clipboardRead(which),
    clipboardWrite: (which, text) => ipc.clipboardWrite(which, text),
    // A plain shell: never Claude Code's lines.
    ptyWriteClaude: refuse,
    worklogResumeLine: refuse,
  };
}

/** Gives the typing focus to the shown project's terminal (after the button or the shortcut showed it). */
export function focusDocumentsTerminal(doc: Document = document): void {
  const pane = doc.querySelector(`[data-testid="documents-terminal"] section:not([hidden])`);
  if (pane) terminalInput(pane)?.focus();
}

/** The folder the suggestion shows: the project folder for the root, control characters as "?". */
export function suggestionText(folder: string): string {
  return folder === ""
    ? "the project folder"
    : visibleText(folder.replace(/[\x00-\x1f\x7f-\x9f]/g, "?"));
}

/** The suggestion's line: why the terminal stayed, and where the document is. */
export function suggestionLine(reason: "busy" | "unsent", folder: string): string {
  const why =
    reason === "busy"
      ? "A command is running in the terminal"
      : "The terminal's command line holds your unsent input";
  return `${why}, so it stayed where it is. The document is in ${suggestionText(folder)}.`;
}

/**
 * Ctrl+click on a link in the terminal's output (TASK-000117), as in the main window's terminals (T-INV-58, D-198):
 * a web address through `open_url` (the document-link gate), a project file — the path guard decides in `fs_stat` —
 * in Documents at its line (where it is open: this window, or the panel).
 */
export function documentsTerminalLinks(app: DocumentsWindowApp): TerminalLinks {
  const notify = (text: string) => app.window.getState().notify(text);
  return {
    isFile: (projectId, path) =>
      Promise.resolve()
        .then(() => app.ipc.fsStat(projectId, path))
        .then(
          (s) => s.kind === "file",
          () => false,
        ),
    open: (projectId, target) => {
      if (target.kind === "url") {
        Promise.resolve()
          .then(() => app.ipc.openUrl(target.url))
          .catch((e: unknown) => notify(`Could not open the link: ${toIpcError(e).message}`));
        return;
      }
      if (!app.window.getState().projects.some((p) => p.id === projectId)) return;
      const store = app.storeFor(projectId);
      store.getState().open(target.path, {
        preview: true,
        ...(target.line === null
          ? {}
          : {
              goto: {
                line: target.line,
                ...(target.column !== null
                  ? { range: [target.column - 1, target.column - 1] as [number, number] }
                  : {}),
              },
            }),
      });
      // Without a line the editor takes the focus (as Ctrl+P's open); with one, the terminal keeps it.
      const id = D.fileDocId(target.path);
      if (target.line === null && store.getState().docs.some((d) => d.id === id))
        store.getState().requestFocus(id);
    },
  };
}

/** The gate bar's text (TASK-000117). */
export const GATED_TEXT =
  "Kodare has not opened this folder before, so its terminals wait until you start them or trust the project in Kodare's main window.";

export interface DocumentsTerminalAreaProps {
  app: DocumentsWindowApp;
  /** The project shown now. */
  project: InboxProject;
  /** The main window's open projects (a closed one's pane goes; its shell ended with it). */
  projects: readonly InboxProject[];
  /** The pane takes the whole window (its menu's "Zoom"). */
  zoomed: boolean;
  setZoomed(zoomed: boolean): void;
}

/** The splitter and the panes below the editor; hidden (the shells running on) while the pane is not shown. */
export function DocumentsTerminalArea({
  app,
  project,
  projects,
  zoomed,
  setZoomed,
}: DocumentsTerminalAreaProps) {
  const win = app.window;
  const { visible, split } = useStore(win, (s) => s.terminal);
  const status = app.terminalStatus;
  /** The projects whose pane was shown: their shells run. */
  const [started, setStarted] = useState<readonly string[]>([]);
  useEffect(() => {
    if (visible && !started.includes(project.id)) setStarted((s) => [...s, project.id]);
  }, [visible, project.id, started]);
  useEffect(() => {
    setStarted((s) => {
      const open = s.filter((id) => projects.some((p) => p.id === id));
      return open.length === s.length ? s : open;
    });
  }, [projects]);
  useEffect(() => {
    if (!visible && zoomed) setZoomed(false);
  }, [visible, zoomed, setZoomed]);

  const area = useRef<HTMLDivElement>(null);
  const drag = useRef<{ height: number; split: number } | null>(null);
  return (
    <>
      {visible && !zoomed && (
        <Splitter
          orientation="horizontal"
          label="Resize the terminal"
          valueNow={(1 - split) * 100}
          onDragStart={() => {
            const body = area.current?.parentElement;
            drag.current = { height: body?.getBoundingClientRect().height ?? 0, split };
          }}
          onDrag={(_dx, dy) => {
            const d = drag.current;
            if (!d || d.height <= 0) return;
            win.getState().setTerminal({ split: d.split - dy / d.height });
          }}
          onReset={() => win.getState().setTerminal({ split: TERMINAL_SPLIT_DEFAULT })}
        />
      )}
      <div
        ref={area}
        hidden={!visible}
        className={`documents-terminal${zoomed ? " documents-terminal--zoomed" : ""}`}
        style={zoomed ? undefined : { flexBasis: `${split * 100}%` }}
        data-testid="documents-terminal"
      >
        {projects
          .filter((p) => started.includes(p.id))
          .map((p) => (
            <ProjectTerminal
              key={p.id}
              app={app}
              project={p}
              current={p.id === project.id}
              shown={visible}
              status={status}
              zoomed={zoomed}
              toggleZoom={() => setZoomed(!zoomed)}
            />
          ))}
      </div>
    </>
  );
}

interface ProjectTerminalProps {
  app: DocumentsWindowApp;
  project: InboxProject;
  current: boolean;
  shown: boolean;
  status: StatusPoller;
  zoomed: boolean;
  toggleZoom(): void;
}

/** One project's shell, following its active document's folder. */
function ProjectTerminal({
  app,
  project,
  current,
  shown,
  status,
  zoomed,
  toggleZoom,
}: ProjectTerminalProps) {
  const notify = (text: string) => app.window.getState().notify(text);
  const links = useMemo(() => documentsTerminalLinks(app), [app]);
  /** The last start was refused by the terminal gate; `attempt` starts the pane again ("Try again"). */
  const [gated, setGated] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const latestNotify = useRef(notify);
  latestNotify.current = notify;
  const follower = useMemo(
    () =>
      createFollower({
        cd: (folder) => app.ipc.documentsTerminalCd(project.id, folder),
        notify: (text) => latestNotify.current(text),
      }),
    [app, project.id],
  );
  const ipc = useMemo(() => documentsTerminalIpc(app.ipc, follower, setGated), [app, follower]);
  const store = app.storeFor(project.id);
  const folder = useStore(store, (s) => folderOf(s.docs.find((d) => d.id === s.activeId)));
  // Where the shell starts: the active document's folder when the pane is first shown.
  const [start] = useState(() => (folder === null ? null : asCwd(folder)));
  const [cwd, setCwd] = useState<string | null>(start);
  const { fontSize, scrollback } = useStore(app.terminalSettings);
  const suggestion = useStore(follower.store, (s) => s.suggestion);
  const reason = useStore(follower.store, (s) => s.reason);
  const sending = useStore(follower.store, (s) => s.sending);

  useEffect(() => {
    const timer = setTimeout(() => follower.want(folder), FOLLOW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [folder, follower]);

  const section = useRef<HTMLElement>(null);
  const active = current && shown;

  return (
    <section
      ref={section}
      className="terminal documents-terminal__pane"
      hidden={!current}
      data-terminal-role="documents"
      data-project-id={project.id}
      tabIndex={0}
      aria-label={TERMINAL_TITLE}
      onFocus={(e) => {
        if (e.target === e.currentTarget) terminalInput(e.currentTarget)?.focus();
      }}
    >
      <TerminalPane
        key={attempt}
        projectId={project.id}
        role="personal"
        title={TERMINAL_TITLE}
        active={active}
        cwd={cwd}
        root={project.root}
        onCwd={(c) => {
          setCwd(c);
          follower.cwd(c);
        }}
        fontSize={fontSize}
        scrollback={scrollback}
        ipc={ipc}
        status={status}
        notify={notify}
        zoomed={zoomed}
        toggleZoom={toggleZoom}
        links={links}
      />
      {gated && (
        <div
          className="terminal-resume documents-terminal__gate"
          role="group"
          aria-label="The terminals have not been started"
          data-keeps-focus=""
        >
          <span className="terminal-resume__text">{GATED_TEXT}</span>
          <button
            type="button"
            title="Bring Kodare's main window forward on this project, where its terminals are started"
            onClick={() =>
              void Promise.resolve()
                .then(() => app.ipc.documentsWindowToMain(project.id, { kind: "terminals" }, true))
                .catch((e: unknown) =>
                  notify(`Could not show it in Kodare: ${toIpcError(e).message}`),
                )
            }
          >
            Show in Kodare
          </button>
          <button
            type="button"
            title="Start the terminal again (after you started the terminals in the main window)"
            onClick={() => {
              setGated(false);
              setAttempt((n) => n + 1);
            }}
          >
            Try again
          </button>
        </div>
      )}
      {suggestion !== null && (
        <div
          className="terminal-resume documents-terminal__suggest"
          role="group"
          aria-label="The document's folder"
          data-keeps-focus=""
        >
          <span className="terminal-resume__text">{suggestionLine(reason, suggestion)}</span>
          <button
            type="button"
            disabled={sending}
            title={
              reason === "unsent"
                ? "Clear the command line and type cd to the folder"
                : "Type cd to the folder once the command has ended"
            }
            onClick={() => void follower.accept()}
          >
            {sending ? "Going…" : "Go there"}
          </button>
          <button
            type="button"
            aria-label="Dismiss"
            title="Dismiss"
            onClick={() => {
              follower.dismiss();
              if (section.current) terminalInput(section.current)?.focus();
            }}
          >
            ×
          </button>
        </div>
      )}
    </section>
  );
}
