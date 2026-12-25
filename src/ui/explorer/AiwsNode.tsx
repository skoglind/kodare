// The AI workspace outside the project, as a second top-level node. Expanding it never creates it;
// Create asks first, naming the path. One inside the project has a badge in the project tree
// instead.
import { Twisty } from "../common/Twisty";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useStore } from "zustand";
import type { AiwsStatus } from "../../ipc/types";
import {
  aiwsActions,
  browsable,
  cautionNote,
  hasOwnNode,
  ownerNotes,
  SOURCE_TEXT,
  STATE_TEXT,
  type AiwsNote,
} from "../../state/aiwsView";
import { asksTrust } from "../../state/projectTrust";
import { folderName } from "../../state/paths";
import type { ExplorerState } from "../../state/projects";
import type { AiwsServices } from "../../session/aiwsActions";
import { focusAfterDialog } from "../Dialog";
import { useAction } from "../useAction";
import { useKept } from "../useKept";
import { isFlag } from "../../state/keptView";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import type { ExplorerServices } from "./ExplorerHost";
import { ExplorerTree, type TreeScope } from "./ExplorerTree";
import { ErrorLine } from "../common/loadStates";

const R = "aiWorkspace" as const;

export function aiwsTreeServices(services: ExplorerServices): ExplorerServices {
  const ipc = services.ipc;
  return {
    ...services,
    // Its paths are not the project's: no Git history of them (the menu entry is hidden too).
    openHistory: undefined,
    // Every command is named, none taken over by a spread: one that is new does not compile before its root is said.
    ipc: {
      fsListDir: (id, path) => ipc.fsListDir(id, path, R),
      fsRename: (id, path, name) => ipc.fsRename(id, path, name, R),
      fsCreateFile: (id, dir, name) => ipc.fsCreateFile(id, dir, name, R),
      fsCreateDir: (id, dir, name) => ipc.fsCreateDir(id, dir, name, R),
      fsTrash: (id, path) => ipc.fsTrash(id, path, R),
      fsMove: (id, path, toDir) => ipc.fsMove(id, path, toDir, R, R),
      fsCopy: (id, path, toDir) => ipc.fsCopy(id, path, toDir, R, R),
      fsDuplicate: (id, path) => ipc.fsDuplicate(id, path, R),
      revealInFileManager: (id, path) => ipc.revealInFileManager(id, path, R),
      fsImportDrop: (id, token, toDir) => ipc.fsImportDrop(id, token, toDir, R),
      // The search field's, which is the project's: this tree has none.
      fsListFiles: ipc.fsListFiles,
      searchStart: ipc.searchStart,
      searchCancel: ipc.searchCancel,
      dropDiscard: ipc.dropDiscard,
      clipboardWrite: ipc.clipboardWrite,
      // The terminals work in the project: a folder of the AI workspace is never sent as a project
      // path (the menu entry is hidden too).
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

interface AiwsNodeProps {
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
  const [open, setOpen] = useKept(projectId, "aiws.open", isFlag, true);
  const [confirming, setConfirming] = useState(false);
  const { busy, error, setError, run } = useAction();
  const trust = services.trust;
  // Not while the question is on the screen already.
  const canAskTrust = useStore(
    trust,
    (s) => s.byProject[projectId]?.kind === "known" && !asksTrust(s, projectId),
  );
  const treeServices = useMemo(() => aiwsTreeServices(services), [services]);
  const scope = useMemo<TreeScope>(
    () => ({
      idPrefix: `explorer-aiws-${projectId}`,
      label: "AI workspace files",
      rootName: "the AI workspace",
      outsideOf: "the AI workspace",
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
  const aiwsExpanded = explorer.aiwsExpanded;
  const treeState = useMemo<ExplorerState>(
    () => ({ expanded: aiwsExpanded ?? [] }),
    [aiwsExpanded],
  );
  const updateTree = useCallback(
    (id: string, fn: (e: ExplorerState) => ExplorerState) =>
      updateExplorer(id, (e) => {
        const before = { expanded: e.aiwsExpanded ?? [] };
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
  }, [path, setError]);

  if (!hasOwnNode(status)) return null;
  const text = STATE_TEXT[status.state];
  const actions = aiwsActions(status);
  // A sensitive or refused folder is said first, in its tone.
  const caution = cautionNote(status);
  const notes: AiwsNote[] = [...(caution ? [caution] : []), ...ownerNotes(status)];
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
          <Twisty open={open} />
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
                <p
                  key={n.text}
                  className={`aiws-node__note ${n.tone === "error" ? "error-line" : "aiws-node__note--warning"}`}
                >
                  {n.text}
                </p>
              ))}
              {error && <ErrorLine className="aiws-node__note">{error}</ErrorLine>}
              <div className="aiws-node__actions">
                {actions.includes("create") && (
                  <Button busy={busy} onClick={() => setConfirming(true)}>
                    Create AI workspace…
                  </Button>
                )}
                {actions.includes("trust") && canAskTrust && (
                  <Button
                    onClick={() => {
                      trust.getState().ask(projectId);
                      // This button goes: the question stands at the top of the window.
                      focusAfterDialog(() => document.getElementById(toggleId));
                    }}
                  >
                    Trust this project…
                  </Button>
                )}
                {actions.includes("takeOwnership") && (
                  <Button onClick={() => aiws.openSettings(projectId)}>Project settings…</Button>
                )}
                {actions.includes("checkAgain") && (
                  <Button busy={busy} onClick={() => run(() => aiws.refresh(projectId))}>
                    Check again
                  </Button>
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
          onEscape={() => setConfirming(false)}
          actions={
            <>
              <Button
                kind="primary"
                onClick={() => {
                  setConfirming(false);
                  run(() => aiws.create(projectId, status.path));
                  // The button that asked goes when the folder is there.
                  focusAfterDialog(() => document.getElementById(toggleId));
                }}
              >
                Create
              </Button>
              <Button autoFocus onClick={() => setConfirming(false)}>
                Cancel
              </Button>
            </>
          }
        >
          <p className="dialog__note">
            <code>{status.path}</code> (from {SOURCE_TEXT[status.source]})
          </p>
        </DialogCard>
      )}
    </section>
  );
}
