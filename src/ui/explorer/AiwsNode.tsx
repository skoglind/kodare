// The Explorer's "AI workspace" node (T-M5-07, REQ-AIW-10, REQ-WS-01): below the project tree, the AI workspace outside
// the project as a second top-level node — its folder name (the full path as tooltip) and its state. A usable one is
// browsed and edited with the same tree, every call under `root: "aiWorkspace"` (D-114); a missing one offers Create
// (after a confirmation naming the path; expanding never creates it, AC-M5-04); an unconfirmed one points to "Trust
// this project" in Settings (D-135); another project's record or lock is said with its name (H9). An AI workspace
// inside the project has no node: its folder carries a badge in the project tree (D-138).
import { useCallback, useEffect, useMemo, useState } from "react";
import { toIpcError } from "../../ipc/errors";
import type { AiwsStatus } from "../../ipc/types";
import {
  aiwsActions,
  browsable,
  cautionNote,
  folderName,
  hasOwnNode,
  ownerNotes,
  SOURCE_TEXT,
  STATE_TEXT,
  type AiwsNote,
} from "../../state/aiwsView";
import type { ExplorerState } from "../../state/projects";
import type { AiwsServices } from "../../session/aiwsActions";
import { focusAfterDialog } from "../Dialog";
import { DialogButton, DialogCard } from "../common/DialogCard";
import type { ExplorerServices } from "./ExplorerHost";
import { ExplorerTree, type TreeScope } from "./ExplorerTree";

const R = "aiWorkspace" as const;

/** The Explorer's services for the AI workspace's tree: every file call under its root, its own folder changes. */
export function aiwsTreeServices(services: ExplorerServices): ExplorerServices {
  const ipc = services.ipc;
  return {
    ...services,
    // Its paths are not the project's: no Git history of them (T-INV-36; the menu entry is hidden too).
    openHistory: undefined,
    ipc: {
      ...ipc,
      fsListDir: (id, path, showExcluded) => ipc.fsListDir(id, path, showExcluded, R),
      fsRename: (id, path, name) => ipc.fsRename(id, path, name, R),
      fsCreateFile: (id, dir, name) => ipc.fsCreateFile(id, dir, name, R),
      fsCreateDir: (id, dir, name) => ipc.fsCreateDir(id, dir, name, R),
      fsTrash: (id, path) => ipc.fsTrash(id, path, R),
      fsMove: (id, path, toDir) => ipc.fsMove(id, path, toDir, R, R),
      fsCopy: (id, path, toDir) => ipc.fsCopy(id, path, toDir, R, R),
      fsDuplicate: (id, path) => ipc.fsDuplicate(id, path, R),
      revealInFileManager: (id, path) => ipc.revealInFileManager(id, path, R),
      fsImportDrop: (id, token, toDir) => ipc.fsImportDrop(id, token, toDir, R),
      // The terminals work in the project: a folder of the AI workspace is never sent as a project path (F-M5-04;
      // the menu entry is hidden too).
      terminalCd: () =>
        Promise.reject(new Error("the terminals cannot open a folder of the AI workspace")),
    },
    changes: services.aiwsChanges,
    activeFiles: undefined,
    reveals: undefined,
    openFile: (id, path, options) => services.openFile(id, path, { ...options, root: R }),
    // The save dialog starts in a project folder: a selection here does not move it.
    selected: () => {},
    pathMoved: (id, from, to) => services.pathMoved(id, from, to, R),
  };
}

export interface AiwsNodeProps {
  projectId: string;
  status: AiwsStatus | null;
  active: boolean;
  explorer: ExplorerState;
  updateExplorer(id: string, fn: (e: ExplorerState) => ExplorerState): void;
  services: ExplorerServices;
  aiws: AiwsServices;
}

export function AiwsNode({
  projectId,
  status,
  active,
  explorer,
  updateExplorer,
  services,
  aiws,
}: AiwsNodeProps) {
  const [open, setOpen] = useState(true);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const treeServices = useMemo(() => aiwsTreeServices(services), [services]);
  const scope = useMemo<TreeScope>(
    () => ({
      idPrefix: `explorer-aiws-${projectId}`,
      label: "AI workspace files",
      rootName: "the AI workspace",
      outsideOf: "the AI workspace",
      // Its folders are not the project's: no terminal there, no project history (T-INV-36).
      hide:
        status?.state === "notWritable"
          ? [
              "openInTerminal",
              "newFile",
              "newFolder",
              "rename",
              "duplicate",
              "trash",
              "cut",
              "paste",
              "showHistory",
            ]
          : ["openInTerminal", "showHistory"],
    }),
    [projectId, status?.state],
  );
  // Its own expanded folders, kept in project.json next to the project's (`aiwsExpanded`).
  const aiwsExpanded = explorer.aiwsExpanded;
  const treeState = useMemo<ExplorerState>(
    () => ({ expanded: aiwsExpanded ?? [], showExcluded: explorer.showExcluded }),
    [aiwsExpanded, explorer.showExcluded],
  );
  const updateTree = useCallback(
    (id: string, fn: (e: ExplorerState) => ExplorerState) =>
      updateExplorer(id, (e) => {
        const before = { expanded: e.aiwsExpanded ?? [], showExcluded: e.showExcluded };
        const next = fn(before);
        return next === before || next.expanded === before.expanded
          ? e
          : { ...e, aiwsExpanded: next.expanded };
      }),
    [updateExplorer],
  );

  // Another AI workspace: a question or a failure about the old one goes.
  const path = status?.path;
  useEffect(() => {
    setConfirming(false);
    setError(null);
  }, [path]);

  if (!hasOwnNode(status)) return null;
  const text = STATE_TEXT[status.state];
  const actions = aiwsActions(status);
  // A sensitive or refused folder is said first, in its tone (D-143).
  const caution = cautionNote(status);
  const notes: AiwsNote[] = [...(caution ? [caution] : []), ...ownerNotes(status)];
  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    action()
      .catch((e: unknown) => setError(toIpcError(e).message))
      .finally(() => setBusy(false));
  };
  const toggleId = `aiws-node-${projectId}`;

  return (
    <section className="aiws-node" aria-labelledby={toggleId} data-state={status.state}>
      <div className="aiws-node__header">
        <button
          type="button"
          id={toggleId}
          className="aiws-node__toggle"
          aria-expanded={open}
          title={status.path}
          onClick={() => setOpen((o) => !o)}
        >
          <span className="explorer__twisty" aria-hidden="true">
            {open ? "▾" : "▸"}
          </span>
          <span className="aiws-node__title">AI workspace</span>
          <span className="aiws-node__name">{folderName(status.path)}</span>
        </button>
        {status.state !== "ok" && (
          <span className={`aiws-node__state aiws-node__state--${status.state}`}>{text.label}</span>
        )}
        {status.state === "ok" && caution && (
          <span className="aiws-node__state aiws-node__state--caution" title={caution.text}>
            Sensitive folder
          </span>
        )}
      </div>
      {open && (
        <div className="aiws-node__body">
          {(!browsable(status) || notes.length > 0 || error) && (
            <div className="aiws-node__info">
              {!browsable(status) && (
                <p className="aiws-node__note">
                  <code>{status.path}</code>: {text.explanation}
                </p>
              )}
              {notes.map((n) => (
                <p key={n.text} className={`aiws-node__note aiws-node__note--${n.tone}`}>
                  {n.text}
                </p>
              ))}
              {error && (
                <p className="aiws-node__note aiws-node__note--error" role="alert">
                  {error}
                </p>
              )}
              <div className="aiws-node__actions">
                {actions.includes("create") && (
                  <button type="button" disabled={busy} onClick={() => setConfirming(true)}>
                    Create AI workspace…
                  </button>
                )}
                {actions.includes("trust") && (
                  <button type="button" onClick={() => aiws.openSettings(projectId)}>
                    Trust this project…
                  </button>
                )}
                {actions.includes("takeOwnership") && (
                  <button type="button" onClick={() => aiws.openSettings(projectId)}>
                    Project settings…
                  </button>
                )}
                {actions.includes("checkAgain") && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => run(() => aiws.refresh(projectId))}
                  >
                    Check again
                  </button>
                )}
              </div>
            </div>
          )}
          {browsable(status) && (
            <ExplorerTree
              key={status.path}
              projectId={projectId}
              root={status.path}
              active={active}
              explorer={treeState}
              updateExplorer={updateTree}
              services={treeServices}
              scope={scope}
            />
          )}
        </div>
      )}
      {confirming && (
        <DialogCard
          modal
          tone="info"
          titleId={`aiws-create-${projectId}`}
          title="Create the AI workspace folder?"
          onEscape={() => {
            setConfirming(false);
            focusAfterDialog(() => document.getElementById(toggleId));
          }}
          actions={
            <>
              <DialogButton
                kind="accent"
                onClick={() => {
                  setConfirming(false);
                  run(() => aiws.create(projectId, status.path));
                  focusAfterDialog(() => document.getElementById(toggleId));
                }}
              >
                Create
              </DialogButton>
              <DialogButton
                autoFocus
                onClick={() => {
                  setConfirming(false);
                  focusAfterDialog(() => document.getElementById(toggleId));
                }}
              >
                Cancel
              </DialogButton>
            </>
          }
        >
          <p className="dialog__note">
            <code>{status.path}</code> (from {SOURCE_TEXT[status.source]}). Only the folder (and
            Kodare's owner record in it) is created; Initialize structure in Settings adds the
            standard folders.
          </p>
        </DialogCard>
      )}
    </section>
  );
}
