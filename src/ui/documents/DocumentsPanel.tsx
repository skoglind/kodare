import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useElementSize } from "../useElementSize";
import { usePointerDrag } from "../usePointerDrag";
import { sidewaysWheel } from "../sidewaysWheel";
import { shownPath } from "../../state/wirePath";
import { useStore } from "zustand";
import * as D from "../../state/documents";
import { parseView } from "../../state/viewKinds";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import type { NoticeLevel } from "../../state/notices";
import { parentOf } from "../../state/explorer";
import { ContextMenu, isMenuKey } from "../ContextMenu";
import { matchDocumentShortcut, shortcutLabel, shortcutStore } from "../../state/shortcuts";
import { commandKey, otherModifier } from "../../state/platform";
import { runDocumentCommand, saveAll } from "./documentCommands";
import { TabList } from "../common/TabList";
import { ConfirmCard } from "../common/DialogCard";
import { SaveQuestion } from "../common/SaveQuestion";
import type { DocumentsServices } from "./DocumentsHost";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import type { EditorCache } from "./CodeView";
import { DocumentView } from "./DocumentView";
import { DocumentsPlace } from "./editorPrefs";
import { pruneEditors } from "../../state/viewState";
import { RestoreBackupDialog } from "./RestoreBackupDialog";
import logoUrl from "../../../assets/brand/kodare-paths.svg";
import {
  decisionIcon,
  iconFor,
  iconNamed,
  jiraIcon,
  pullRequestIcon,
  taskIcon,
} from "../explorer/icons";
import { themeStore } from "../appearance";
import { ErrorBoundary } from "../ErrorBoundary";
import { SaveDialog } from "./SaveDialog";
import { decisionTitle, MARKER_TEXT, markerOf, NO_DECISIONS } from "../../state/decisions";
import type { DecisionsSummary, TasksSummary } from "../../ipc/types";
import { NO_TASKS, STATUS_LABEL, hasTaskEdits, taskEdits } from "../../features/tasks";
import { remoteTab, remoteTitles } from "../../state/remoteTitles";
import { itemState, useArchivedItems, type ArchivedItems } from "./archivedItems";

interface DocumentsPanelProps {
  projectId: string;
  store: DocumentsStoreApi;
  services: DocumentsServices;
  place?: "panel" | "window";
}

const NO_SETTINGS = createGlobalSettingsStore();

function tabIcon(doc: D.Doc): string {
  if (doc.kind === "view") {
    const view = parseView(D.viewOf(doc));
    if (view === null) return iconNamed("console");
    switch (view.kind) {
      case "settings":
      case "usage-rules":
        return iconNamed("settings");
      case "jira":
        return jiraIcon();
      case "github":
        return pullRequestIcon();
      case "decision":
      case "decision-history":
        return decisionIcon();
      case "task":
        return taskIcon();
      case "gitdiff":
        return iconFor(view.path, "file");
      case "commit":
      case "githistory":
      case "git-changes":
        return iconNamed("git");
    }
  }
  return iconFor(doc.path ?? doc.title, "file");
}

export function DocumentsPanel({
  projectId,
  store,
  services,
  place = "panel",
}: DocumentsPanelProps) {
  const docs = useStore(store, (s) => s.docs);
  const activeId = useStore(store, (s) => s.activeId);
  const pendingClose = useStore(store, (s) => s.pendingClose);
  const saveAs = useStore(store, (s) => s.saveAs);
  const backupFailed = useStore(store, (s) => s.backupFailed);
  // The drawn tab icons read the theme's colours: a switch redraws the tab row.
  useStore(themeStore, (s) => s.theme);
  useStore(themeStore, (s) => s.colours);
  const settingsDraft = useStore(
    services.settingsView?.store ?? NO_SETTINGS,
    (s) => s.widgetsDraft !== null,
  );
  const decisionsOfProject = useStore(
    services.decisions ?? NO_DECISIONS,
    (s) => s.byProject[projectId],
  );
  const decisionSummary = decisionsOfProject?.kind === "ready" ? decisionsOfProject.summary : null;
  const tasksOfProject = useStore(services.tasks ?? NO_TASKS, (s) => s.byProject[projectId]);
  const tasksSummary = tasksOfProject?.kind === "ready" ? tasksOfProject.summary : null;
  const edits = useStore(taskEdits, (s) => s);
  const remote = useStore(remoteTitles, (s) => s.byProject[projectId]);
  const actions = store.getState();
  const active = docs.find((d) => d.id === activeId) ?? null;
  const settingsShown = active !== null && D.isSettings(active);
  const row = D.fileTabs({ docs });
  /** Unsaved changes, or a task document's held edits. */
  const isDirtyTab = (doc: D.Doc) => {
    const taskId = doc.kind === "view" ? D.taskOf(D.viewOf(doc)!) : null;
    return D.isDirty(doc) || (taskId !== null && hasTaskEdits(edits, projectId, taskId));
  };
  const idsIn = (idOf: (view: D.ViewId) => string | null) =>
    row.flatMap((d) => (d.kind === "view" ? (idOf(D.viewOf(d)!) ?? []) : []));
  const archive = useArchivedItems(
    projectId,
    {
      store: services.decisions ?? NO_DECISIONS,
      summary: decisionSummary,
      ids: idsIn(D.decisionOf),
    },
    { store: services.tasks ?? NO_TASKS, summary: tasksSummary, ids: idsIn(D.taskOf) },
  );
  const shownOf = (d: D.Doc) => shownTab(d, decisionSummary, tasksSummary, remote, archive);
  const shownTabs = new Map(row.map((d) => [d.id, shownOf(d)] as const));
  const hints = D.folderHints(
    row.map((d) => ({ id: d.id, title: shownTabs.get(d.id)!.title, folders: D.foldersOf(d) })),
  );
  const fullTitle = (d: D.Doc) => {
    const title = (shownTabs.get(d.id) ?? shownOf(d)).title;
    const hint = hints.get(d.id);
    return hint ? `${title} — ${hint}` : title;
  };
  // The document shown before Settings: "Documents" returns to it.
  const lastDoc = useRef<string | null>(null);
  if (active !== null && !settingsShown) lastDoc.current = active.id;
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const restoringDoc = docs.find((d) => d.id === restoring && d.kind === "file" && d.path !== null);
  // The tab closed (or was renamed) while its backups were shown: the dialog ends.
  useEffect(() => {
    if (restoring !== null && !restoringDoc) setRestoring(null);
  }, [restoring, restoringDoc]);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  // The host's cache outlives the panel and is pruned by the host; this one is the fallback for
  // tests without a host.
  const ownEditors = useRef<EditorCache>(new Map());
  const hostEditors = services.editorsFor?.(projectId);
  const editors = hostEditors ?? ownEditors.current;
  useEffect(() => {
    if (!hostEditors) pruneEditors(ownEditors.current, docs);
  }, [docs, hostEditors]);
  const [measured, { width: stripWidth }] = useElementSize<HTMLDivElement>();
  const strip = useCallback(
    (el: HTMLDivElement) => {
      measured(el);
      const still = sidewaysWheel(el);
      return () => {
        measured(null);
        still?.();
      };
    },
    [measured],
  );
  /** What sets the active tab's width. */
  const activeText = active ? `${fullTitle(active)}\n${isDirtyTab(active)}` : "";
  useEffect(() => {
    if (!activeId) return;
    // The whole tab: its × is beside the label.
    const whole = tabRefs.current.get(activeId)?.parentElement;
    whole?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeId, activeText, stripWidth]);
  const tabId = (d: D.Doc) => `doc-tab-${projectId}-${D.domId(d)}`;
  const bindings = useStore(shortcutStore, (s) => s.bindings);
  const keysOf = (id: Parameters<typeof shortcutLabel>[0]) =>
    shortcutLabel(id, bindings) || undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  // A tab that takes the focus once the row has rendered.
  const focusTab = useRef<string | null>(null);
  useEffect(() => {
    const id = focusTab.current;
    if (id === null) return;
    focusTab.current = null;
    tabRefs.current.get(id)?.focus();
  });
  /**
   * After a closed tab, menu or switched view took the focused element with it, `prefer`, the active
   * tab or "+" gets the focus, not the page.
   */
  const keepFocus = (prefer?: string) =>
    setTimeout(() => {
      const root = rootRef.current;
      if (!root?.isConnected) return;
      const now = document.activeElement;
      if (now && now !== document.body && root.contains(now)) return;
      if (now && now !== document.body && now.isConnected) return; // moved elsewhere on purpose
      const id = store.getState().activeId;
      const tab = (of: string | null | undefined) => (of ? tabRefs.current.get(of) : undefined);
      (tab(prefer) ?? tab(id))?.focus();
      if (!root.contains(document.activeElement))
        root.querySelector<HTMLElement>(".documents__new")?.focus();
    }, 0);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Only while the focus is in Documents: in a terminal these keys are the shell's.
    const action = matchDocumentShortcut(e, bindings);
    if (action === null) return;
    e.preventDefault();
    // Held down, only the tab switches repeat.
    if (e.repeat && action !== "nextDocument" && action !== "previousDocument") return;
    const onTab = e.target instanceof HTMLElement && e.target.getAttribute("role") === "tab";
    const switched = runDocumentCommand(store, action);
    if (switched !== null) {
      // From a tab to the next tab; from the document to the next document's view.
      if (onTab) focusTab.current = switched;
      else actions.requestFocus(switched);
    }
    keepFocus();
  };

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>, doc: D.Doc) => {
    const i = row.indexOf(doc);
    const to = (j: number) => {
      const next = row[(j + row.length) % row.length];
      if (!next) return;
      actions.activate(next.id);
      tabRefs.current.get(next.id)?.focus();
    };
    const moveKey = commandKey(e) && e.shiftKey && !e.altKey && !otherModifier(e);
    if (moveKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
      actions.move(doc.id, i + (e.key === "ArrowRight" ? 1 : -1));
      // React moves the element: it keeps the focus only if asked again.
      focusTab.current = doc.id;
    } else if (e.ctrlKey || e.altKey || e.metaKey) return;
    else if (e.key === "ArrowRight") to(i + 1);
    else if (e.key === "ArrowLeft") to(i - 1);
    else if (e.key === "Home") to(0);
    else if (e.key === "End") to(row.length - 1);
    else if (e.key === "Delete") void actions.requestClose([doc.id]);
    else if (e.key === "Enter" && doc.preview) actions.pin(doc.id);
    else if (isMenuKey(e)) {
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ id: doc.id, x: r.left, y: r.bottom });
    } else return;
    e.preventDefault();
  };

  const fileItems = (doc: D.Doc | undefined) => {
    if (!doc || doc.kind === "view") return [];
    const items = [];
    if (doc.kind === "untitled" || D.isEditableText(doc))
      items.push({
        label: "Save as…",
        hint: doc.id === activeId ? keysOf("saveDocumentAs") : undefined,
        onSelect: () => void actions.requestSaveAs(doc.id),
      });
    if (doc.kind !== "file" || doc.path === null) return items;
    if (D.compareTexts(doc) !== null)
      items.push({
        label: doc.compare ? "Close comparison" : "Compare with disk",
        disabled: !doc.compare && !D.isDirty(doc) && doc.sync.kind !== "conflict",
        onSelect: () => {
          actions.activate(doc.id);
          actions.compare(doc.id, !doc.compare);
        },
      });
    items.push({
      label: "Reload from disk",
      disabled: doc.load.status !== "loaded",
      onSelect: () => void reloadFromDisk(store, doc.id, services.notify),
    });
    return items;
  };

  const [drop, setDrop] = useState<{ id: string; slot: number } | null>(null);
  /** The gap the pointer is nearest to: 0 before the first tab … row.length after the last. */
  const slotAt = (x: number) =>
    row.reduce((slot, d, i) => {
      const r = tabRefs.current.get(d.id)?.parentElement?.getBoundingClientRect();
      return r && x > r.left + r.width / 2 ? i + 1 : slot;
    }, 0);
  const { begin: beginDrag, suppressClick } = usePointerDrag<string>({
    onStart: () => undefined,
    onMove: (id, e) => setDrop({ id, slot: slotAt(e.clientX) }),
    onDrop: (id, e) => {
      const from = row.findIndex((t) => t.id === id);
      const slot = slotAt(e.clientX);
      if (from >= 0) actions.move(id, slot > from ? slot - 1 : slot);
    },
    onEnd: () => setDrop(null),
  });

  const asking = pendingClose ? docs.find((d) => d.id === pendingClose.queue[0]) : undefined;
  const savingAs = saveAs ? docs.find((d) => d.id === saveAs) : undefined;

  const panelTabId = (t: "documents" | "settings") => `right-tab-${projectId}-${t}`;
  const newKeys = shortcutLabel("newDocument");

  return (
    <div className="documents" ref={rootRef} onKeyDown={onKeyDown}>
      <TabList
        className="panel__header panel__tabs"
        label="Right panel"
        hidden={place === "window"}
        tabClass="panel__tab"
        tabs={[
          { id: "documents", label: "Documents" },
          {
            id: "settings",
            label: (
              <>
                Settings
                {settingsDraft && <span className="documents__dirty" title="Unsaved settings" />}
              </>
            ),
          },
        ]}
        selected={settingsShown ? "settings" : "documents"}
        onSelect={(tab) =>
          tab === "settings" ? actions.openView("settings") : actions.showDocuments(lastDoc.current)
        }
        tabId={panelTabId}
        panelId={() => `doc-panel-${projectId}`}
      />
      <div className="documents__panel">
        {!settingsShown && (
          <div className="documents__bar">
            <div ref={strip} className="documents__tabs" role="tablist" aria-label="Open documents">
              {row.map((doc, index) => {
                const shown = shownTabs.get(doc.id)!;
                const hint = hints.get(doc.id);
                const full = fullTitle(doc);
                const dirty = isDirtyTab(doc);
                const dropClass =
                  drop === null
                    ? ""
                    : `${drop.id === doc.id ? " documents__tab--dragging" : ""}${
                        drop.slot === index ? " documents__tab--drop-before" : ""
                      }${drop.slot === row.length && index === row.length - 1 ? " documents__tab--drop-after" : ""}`;
                return (
                  <div
                    key={doc.id}
                    className={`documents__tab${doc.id === activeId ? " documents__tab--active" : ""}${
                      doc.preview ? " documents__tab--preview" : ""
                    }${dropClass}`}
                    onPointerDown={(e) => {
                      if (e.button === 0) beginDrag(doc.id, e);
                    }}
                  >
                    <div
                      ref={(el) => {
                        if (el) tabRefs.current.set(doc.id, el);
                        else tabRefs.current.delete(doc.id);
                      }}
                      role="tab"
                      id={tabId(doc)}
                      aria-selected={doc.id === activeId}
                      aria-controls={`doc-panel-${projectId}`}
                      aria-label={tabLabel(doc, { ...shown, title: full }, dirty)}
                      tabIndex={doc.id === activeId ? 0 : -1}
                      className="documents__tab-label"
                      title={
                        doc.path === null
                          ? hint
                            ? shown.tooltip.replace(shown.title, full)
                            : shown.tooltip
                          : shownPath(doc.path)
                      }
                      data-doc-id={D.domId(doc)}
                      onClick={() => {
                        if (suppressClick.current) return;
                        actions.activate(doc.id);
                        if (doc.id !== activeId && isWork(doc)) actions.requestFocus(doc.id);
                      }}
                      onDoubleClick={() => actions.pin(doc.id)}
                      onKeyDown={(e) => onTabKey(e, doc)}
                      onAuxClick={(e) => {
                        if (e.button === 1) void actions.requestClose([doc.id]);
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setMenu({ id: doc.id, x: e.clientX, y: e.clientY });
                      }}
                    >
                      <img
                        className="documents__icon"
                        src={tabIcon(doc)}
                        alt=""
                        width={14}
                        height={14}
                      />
                      <span className="documents__title">{shown.title}</span>
                      {hint && (
                        <span className="documents__hint" aria-hidden="true">
                          {hint}
                        </span>
                      )}
                      {dirty && <span className="documents__dirty" aria-hidden="true" />}
                    </div>
                    <button
                      type="button"
                      className="documents__close"
                      tabIndex={-1}
                      aria-label={`Close ${full}`}
                      title={`Close ${full}${doc.id === activeId && keysOf("closeDocument") ? ` (${keysOf("closeDocument")})` : ""}`}
                      onClick={() => void actions.requestClose([doc.id])}
                    >
                      ×
                    </button>
                  </div>
                );
              })}
            </div>
            <button
              type="button"
              className="documents__new"
              aria-label="New file"
              title={newKeys ? `New file (${newKeys})` : "New file"}
              onClick={() => actions.newUntitled()}
            >
              +
            </button>
            {services.openWindow && (
              <button
                type="button"
                className="documents__list"
                aria-label="Open the Documents window"
                title={
                  keysOf("documentsWindow")
                    ? `Open the Documents window (${keysOf("documentsWindow")})`
                    : "Open the Documents window"
                }
                onClick={() => services.openWindow?.()}
              >
                ⧉
              </button>
            )}
          </div>
        )}
        <div
          className="documents__body selectable"
          role="tabpanel"
          id={`doc-panel-${projectId}`}
          aria-labelledby={
            active ? (settingsShown ? panelTabId("settings") : tabId(active)) : undefined
          }
        >
          {active ? (
            <ErrorBoundary key={active.id} area="This document's view">
              <DocumentsPlace.Provider value={place}>
                <DocumentView
                  projectId={projectId}
                  doc={active}
                  cache={editors}
                  store={store}
                  services={services}
                  onRestoreBackup={isRestorable(active) ? () => setRestoring(active.id) : undefined}
                />
              </DocumentsPlace.Provider>
            </ErrorBoundary>
          ) : (
            <div className="documents__empty">
              <img className="documents__logo" src={logoUrl} alt="" width={96} height={96} />
              <p>
                No open documents{keysOf("quickOpen") && `. ${keysOf("quickOpen")} finds a file.`}
              </p>
            </div>
          )}
        </div>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          back={() => tabRefs.current.get(menu.id)}
          onClose={() => {
            setMenu(null);
            keepFocus(menu.id);
          }}
          items={[
            ...(docs.find((d) => d.id === menu.id)?.preview
              ? [{ label: "Keep open", onSelect: () => actions.pin(menu.id) }]
              : []),
            {
              label: "Close",
              hint: menu.id === activeId ? keysOf("closeDocument") : undefined,
              onSelect: () => void actions.requestClose([menu.id]),
            },
            {
              label: "Close others",
              disabled: D.othersOf({ docs, activeId }, menu.id).length === 0,
              onSelect: () =>
                void actions.requestClose(D.othersOf(store.getState(), menu.id).map((d) => d.id)),
            },
            ...SIDES.map(([side, words]) => ({
              label: `Close all${words}`,
              onSelect: () =>
                void actions.requestClose(
                  D.tabsOf(store.getState(), menu.id, side).map((d) => d.id),
                ),
            })),
            ...SIDES.map(([side, words]) => ({
              label: `Save all${words}`,
              hint: side === "all" ? keysOf("saveAllDocuments") : undefined,
              disabled: !D.tabsOf({ docs, activeId }, menu.id, side).some(D.holdsUnsaved),
              onSelect: () => void saveAll(store, D.tabsOf(store.getState(), menu.id, side)),
            })),
            ...fileItems(docs.find((d) => d.id === menu.id)),
            // Only a file that was read as text can take a backup's text.
            ...(isRestorable(docs.find((d) => d.id === menu.id))
              ? [{ label: "Restore backup…", onSelect: () => setRestoring(menu.id) }]
              : []),
            ...(services.otherPlace && docs.some((d) => d.id === menu.id && D.isMovable(d))
              ? [
                  {
                    label: services.otherPlace.label,
                    onSelect: () => services.otherPlace?.move(projectId, menu.id),
                  },
                ]
              : []),
          ]}
        />
      )}
      {restoringDoc && (
        <RestoreBackupDialog
          projectId={projectId}
          path={restoringDoc.path!}
          root={restoringDoc.root}
          title={restoringDoc.title}
          dirty={D.isDirty(restoringDoc)}
          ipc={services.ipc}
          onClose={() => setRestoring(null)}
          onRestore={(text) => {
            const id = restoringDoc.id;
            // Edits the editor has not handed over yet would otherwise land on top of the restored
            // text.
            actions.flushEdits();
            const doc = store.getState().docs.find((d) => d.id === id);
            if (!isRestorable(doc)) {
              services.notify(`${restoringDoc.title} cannot take the backup now`);
              return;
            }
            actions.activate(id);
            actions.edit(id, text);
            const after = store.getState().docs.find((d) => d.id === id);
            services.notify(
              after && D.isDirty(after)
                ? `Loaded the backup into ${restoringDoc.title} as unsaved changes`
                : `The backup is the same as ${restoringDoc.title} on disk`,
            );
          }}
        />
      )}
      {asking && !savingAs && (
        <SaveQuestion
          key={asking.id}
          title={
            D.holdsUnsaved(asking) && !D.isDirty(asking)
              ? // The tab holds the only copy.
                `${fullTitle(asking)} was deleted on disk. Save it again?`
              : `Save the changes to ${fullTitle(asking)}?`
          }
          onAnswer={(answer) => actions.answerClose(answer)}
        />
      )}
      {backupFailed && !asking && !savingAs && (
        <BackupFailedQuestion
          key={backupFailed.uid}
          title={backupFailed.title}
          message={backupFailed.message}
          onSave={() => void actions.saveWithoutBackup()}
          onCancel={() => actions.dismissBackupFailed()}
        />
      )}
      {savingAs && (
        <SaveDialog
          projectId={projectId}
          title={savingAs.title}
          {...(savingAs.kind === "file" && savingAs.path !== null
            ? {
                saveAs: true,
                initialName: savingAs.title,
                ...(savingAs.root === "project" ? { initialFolder: parentOf(savingAs.path) } : {}),
              }
            : {})}
          services={services}
          onSave={(path) => actions.saveAsPath(savingAs.id, path)}
          onCancel={() => actions.cancelSaveAs()}
        />
      )}
    </div>
  );
}

/** As the watcher would check it; when nothing changed, a notice says so. */
async function reloadFromDisk(
  store: DocumentsStoreApi,
  id: string,
  notify: (text: string, level?: NoticeLevel) => void,
): Promise<void> {
  const before = store.getState().docs.find((d) => d.id === id);
  if (!before) return;
  const checked = await store.getState().recheck([id]);
  const after = store.getState().docs.find((d) => d.uid === before.uid);
  // A failed read is said by the check; a change shows in the tab.
  if (!after || checked.get(before.uid) !== true) return;
  if (after.sync !== before.sync || after.load !== before.load || after.sync.kind === "deleted")
    return;
  notify(`${after.title} has not changed on disk`, "info");
}

/** A task or a decision: a click on its tab moves into it, so that Esc leads back to its row. */
function isWork(doc: D.Doc): boolean {
  const kind = parseView(D.viewOf(doc))?.kind;
  return kind === "task" || kind === "decision";
}

const isRestorable = (d: D.Doc | undefined): d is D.Doc =>
  !!d &&
  d.kind === "file" &&
  d.path !== null &&
  d.load.status === "loaded" &&
  d.load.content.kind === "text" &&
  d.load.content.editable;

const SIDES: [D.TabSide, string][] = [
  ["all", ""],
  ["left", " to the left"],
  ["right", " to the right"],
];

function BackupFailedQuestion({
  title,
  message,
  onSave,
  onCancel,
}: {
  title: string;
  message: string;
  onSave(): void;
  onCancel(): void;
}) {
  return (
    <ConfirmCard
      modal
      tone="danger"
      title={`Save ${title} without a backup?`}
      confirm="Save without backup"
      onConfirm={onSave}
      onCancel={onCancel}
    >
      <p>{message}</p>
      <p>The version on disk is overwritten and cannot be brought back.</p>
    </ConfirmCard>
  );
}

interface ShownTab {
  title: string;
  tooltip: string;
  state: string | null;
}

export function shownTab(
  doc: D.Doc,
  summary: DecisionsSummary | null,
  tasks: TasksSummary | null = null,
  remote?: Readonly<Record<string, string>>,
  archive: ArchivedItems = { decisions: null, tasks: null },
): ShownTab {
  const view = D.viewOf(doc);
  const read = view !== null ? remoteTab(view, remote) : null;
  if (read) return { ...read, state: null };
  const taskId = view !== null ? D.taskOf(view) : null;
  if (taskId !== null) {
    const { entry, place } = itemState(taskId, tasks, archive.tasks);
    const title = entry?.title ? `${taskId} · ${entry.title}` : taskId;
    return withState(title, PLACE_TEXT[place] ?? (entry && STATUS_LABEL[entry.status]));
  }
  const decisionId = view !== null ? D.decisionOf(view) : null;
  if (decisionId === null) return { title: doc.title, tooltip: doc.title, state: null };
  const { entry, place } = itemState(decisionId, summary, archive.decisions);
  const marker = markerOf(entry);
  return withState(
    decisionTitle(decisionId, entry),
    PLACE_TEXT[place] ?? (marker && MARKER_TEXT[marker]),
  );
}

const PLACE_TEXT: Partial<Record<ReturnType<typeof itemState>["place"], string>> = {
  archived: "archived",
  gone: "no longer exists",
};

const withState = (title: string, state: string | null): ShownTab => ({
  title,
  tooltip: state ? `${title} — ${state}` : title,
  state,
});

function tabLabel(doc: D.Doc, shown: ShownTab, dirty = D.isDirty(doc)): string {
  if (dirty) return `${shown.title}, unsaved changes`;
  if (shown.state) return `${shown.title}, ${shown.state}`;
  return doc.preview ? `${shown.title}, preview` : shown.title;
}
