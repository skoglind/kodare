// The Documents panel (REQ-DOC-02..05, -14; AC-M3-16..18, -43): tab bar with dirty dots, "+", close, "Close others"
// and Close all / Save all (to the left / right, D-066), "Restore backup…" (REQ-DOC-25), the active document, Ctrl+S, the Save / Discard / Cancel question and the save dialog.
// The panel's own header is a tab row, "Documents | Settings" (D-095), as the left panel's "Files | Workspace":
// Settings is a tab of the panel, not one in the documents' tab row.
// Text is shown in CodeMirror (T-M3-08); the Markdown preview (T-M3-09) and the CSV / log views (T-M3-10) add modes.
import { useEffect, useRef, useState, type KeyboardEvent, useId } from "react";
import { shownPath } from "../../state/wirePath";
import { useStore } from "zustand";
import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import type { NoticeLevel } from "../../state/notices";
import { parentOf } from "../../state/explorer";
import { ContextMenu } from "../ContextMenu";
import { matchDocumentShortcut, shortcutLabel, shortcutStore } from "../shortcuts";
import { commandKey, otherModifier } from "../platform";
import { runDocumentCommand, saveAll } from "./documentCommands";
import { focusAfterDialog } from "../Dialog";
import { DialogButton, DialogCard } from "../common/DialogCard";
import type { DocumentsServices } from "./DocumentsHost";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import type { EditorCache } from "./CodeView";
import { DocumentView } from "./DocumentView";
import { DocumentsPlace } from "./editorPrefs";
import { pruneEditors } from "./viewState";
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
import {
  decisionTitle,
  MARKER_TEXT,
  markerOf,
  NO_DECISIONS,
  type DecisionMarker,
} from "../../state/decisions";
import type { DecisionsSummary, TasksSummary } from "../../ipc/types";
import { NO_TASKS, STATUS_LABEL } from "../../state/tasks";
import { hasTaskEdits, taskEdits } from "./task/taskEdits";
import { remoteTab, remoteTitles } from "../../state/remoteTitles";

export interface DocumentsPanelProps {
  projectId: string;
  store: DocumentsStoreApi;
  services: DocumentsServices;
  /** The Documents window (TASK-000090) shows the tab row without the panel's "Documents | Settings" header. */
  place?: "panel" | "window";
}

const NO_SETTINGS = createGlobalSettingsStore();

/** What a tab shows before its title (F14-17): Jira, Settings, an agent's output, or the file's type icon. */
function tabIcon(doc: D.Doc): string {
  if (doc.kind === "view") {
    const view = D.viewOf(doc) ?? "";
    if (view === "settings") return iconNamed("settings");
    if (view.startsWith("jira:")) return jiraIcon();
    if (view.startsWith("github:")) return pullRequestIcon();
    if (view.startsWith("decision:") || view === D.DECISION_HISTORY_VIEW) return decisionIcon();
    if (view.startsWith("task:")) return taskIcon();
    // A file's change (T-INV-33): the file's type icon.
    const diffPath = D.gitDiffPathOf(view);
    if (diffPath !== null) return iconFor(diffPath, "file");
    // A commit or a history (T-INV-36).
    if (D.commitOf(view) !== null || D.gitHistoryPathOf(view) !== null) return iconNamed("git");
    return iconNamed("console");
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
  // The drawn tab icons (Jira, decision, pull request) read the theme's colours: a switch redraws the tab row
  // (T-THEME-d, TH-04; icons.ts keeps one value per theme).
  useStore(themeStore, (s) => s.theme);
  // The Settings tab's unsaved choices (one draft for the app, F-M9-A-01): shown on its tab like a dirty file.
  const settingsDraft = useStore(
    services.settingsView?.store ?? NO_SETTINGS,
    (s) => s.widgetsDraft !== null,
  );
  // Decision tabs' titles and status markers (T-M7-01).
  const decisionsOfProject = useStore(
    services.decisions ?? NO_DECISIONS,
    (s) => s.byProject[projectId],
  );
  const decisionSummary = decisionsOfProject?.kind === "ready" ? decisionsOfProject.summary : null;
  // Task tabs' titles and states (T-TASK-e), and whether a task holds unsaved edits (the tab's dot).
  const tasksOfProject = useStore(services.tasks ?? NO_TASKS, (s) => s.byProject[projectId]);
  const tasksSummary = tasksOfProject?.kind === "ready" ? tasksOfProject.summary : null;
  const edits = useStore(taskEdits, (s) => s);
  // Pull-request and Jira issue tabs' titles once read (T-INV-38, WA-23).
  const remote = useStore(remoteTitles, (s) => s.byProject[projectId]);
  const actions = store.getState();
  const active = docs.find((d) => d.id === activeId) ?? null;
  const settingsShown = active !== null && D.isSettings(active);
  // The documents' tab row: Settings is the panel's own tab (D-095).
  const row = D.fileTabs({ docs });
  /** Unsaved changes, or a task document's held edits (T-TASK-g): the tab's dot. */
  const isDirtyTab = (doc: D.Doc) => {
    const taskId = doc.kind === "view" ? D.taskOf(D.viewOf(doc)!) : null;
    return D.isDirty(doc) || (taskId !== null && hasTaskEdits(edits, projectId, taskId));
  };
  const closedCount = useStore(store, (s) => s.closedTabs.length);
  // Each tab's title, and for tabs of the same title the folder that tells them apart (T-INV-64, DOC-10).
  const shownTabs = new Map(
    row.map((d) => [d.id, shownTab(d, decisionSummary, tasksSummary, remote)] as const),
  );
  const hints = D.folderHints(
    row.map((d) => ({ id: d.id, title: shownTabs.get(d.id)!.title, folders: D.foldersOf(d) })),
  );
  /** A tab's title with its folder ("commands.rs — fs"): its accessible name, tooltip and close question say it. */
  const fullTitle = (d: D.Doc) => {
    const title = shownTabs.get(d.id)?.title ?? shownTab(d, decisionSummary, tasksSummary).title;
    const hint = hints.get(d.id);
    return hint ? `${title} — ${hint}` : title;
  };
  // The document shown before Settings: "Documents" returns to it.
  const lastDoc = useRef<string | null>(null);
  if (active !== null && !settingsShown) lastDoc.current = active.id;
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  /** The tab whose backups are shown (REQ-DOC-25). */
  const [restoring, setRestoring] = useState<string | null>(null);
  const restoringDoc = docs.find((d) => d.id === restoring && d.kind === "file" && d.path !== null);
  // The tab closed (or was renamed) while its backups were shown: the dialog ends, the focus stays in Documents
  // (F-T-M4-16-08).
  useEffect(() => {
    if (restoring !== null && !restoringDoc) setRestoring(null);
  }, [restoring, restoringDoc]);
  const tabRefs = useRef(new Map<string, HTMLDivElement>());
  // Editor states of open documents (undo history, caret), dropped when their tab closes (F-T-M3-08-05).
  // Kept by the host per project when it provides one, so hiding Documents keeps them (F-M3-A-04).
  // The host prunes its cache itself; this panel only prunes its own fallback (tests without a host cache).
  const ownEditors = useRef<EditorCache>(new Map());
  const hostEditors = services.editorsFor?.(projectId);
  const editors = hostEditors ?? ownEditors.current;
  useEffect(() => {
    if (!hostEditors) pruneEditors(ownEditors.current, docs);
  }, [docs, hostEditors]);
  // The active tab is scrolled into view in an overflowing tab bar (a file opened from the Explorer, a closed
  // neighbour).
  useEffect(() => {
    if (activeId)
      tabRefs.current.get(activeId)?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId]);
  const tabId = (d: D.Doc) => `doc-tab-${projectId}-${D.domId(d)}`;
  // The keys in force (D-108): the tooltips and menus show them.
  const bindings = useStore(shortcutStore, (s) => s.bindings);
  const keysOf = (id: Parameters<typeof shortcutLabel>[0]) =>
    shortcutLabel(id, bindings) || undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  const listButton = useRef<HTMLButtonElement>(null);
  // A tab that takes the focus once the row has rendered (a keyboard move or switch, T-INV-64).
  const focusTab = useRef<string | null>(null);
  useEffect(() => {
    const id = focusTab.current;
    if (id === null) return;
    focusTab.current = null;
    tabRefs.current.get(id)?.focus();
  });
  /**
   * The focus stays in Documents (T-UX-01): after a closed tab or a switched view took the focused element with it, the
   * active tab (or "+") gets it — not the page.
   */
  const keepFocus = () =>
    setTimeout(() => {
      const root = rootRef.current;
      if (!root?.isConnected) return;
      const now = document.activeElement;
      if (now && now !== document.body && root.contains(now)) return;
      if (now && now !== document.body && now.isConnected) return; // moved elsewhere on purpose
      const id = store.getState().activeId;
      (id !== null ? tabRefs.current.get(id) : undefined)?.focus();
      if (!root.contains(document.activeElement))
        root.querySelector<HTMLElement>(".documents__new")?.focus();
    }, 0);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // The document keys (Ctrl+S, Ctrl+W, Ctrl+PageDown …; T-INV-64, D-197) act only while the focus is in Documents:
    // in a terminal they are the shell's. Configurable in Settings › Keyboard.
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

  // Tab bar keyboard (WAI-ARIA tabs, F-T-M3-07-07): arrows / Home / End move and activate, Delete closes,
  // the context menu key or Shift+F10 opens "Close / Close others"; Ctrl+Shift+←/→ move the tab (T-INV-64, DOC-11).
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>, doc: D.Doc) => {
    const i = row.indexOf(doc);
    const to = (j: number) => {
      const next = row[(j + row.length) % row.length];
      if (!next) return;
      actions.activate(next.id);
      tabRefs.current.get(next.id)?.focus();
    };
    // Cmd+Shift+←/→ on macOS (TASK-000122).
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
    // Enter keeps a preview tab, as a double click does (F-T-M4-10-03).
    else if (e.key === "Enter" && doc.preview) actions.pin(doc.id);
    else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      const r = e.currentTarget.getBoundingClientRect();
      setMenu({ id: doc.id, x: r.left, y: r.bottom });
    } else return;
    e.preventDefault();
  };

  /**
   * The tab menu's items for a file tab (T-INV-65): "Save as…" (also an untitled document's), "Compare with disk"
   * while it holds unsaved changes, and "Reload from disk" — the re-check the watcher would make (DOC-28).
   */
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

  // Dragging a tab to another place in the row (T-INV-64, DOC-11; pointer events, as the Explorer's moves, D-032):
  // it starts after 5 px, a line shows where the tab lands.
  const drag = useRef<{ id: string; x: number; pointer: number; moving: boolean } | null>(null);
  const [drop, setDrop] = useState<{ id: string; slot: number } | null>(null);
  /** The gap the pointer is nearest to: 0 before the first tab … row.length after the last. */
  const slotAt = (x: number) =>
    row.reduce((slot, d, i) => {
      const r = tabRefs.current.get(d.id)?.parentElement?.getBoundingClientRect();
      return r && x > r.left + r.width / 2 ? i + 1 : slot;
    }, 0);
  const endDrag = (x: number | null) => {
    const d = drag.current;
    drag.current = null;
    setDrop(null);
    if (!d?.moving || x === null) return;
    const from = row.findIndex((t) => t.id === d.id);
    const slot = slotAt(x);
    if (from >= 0) actions.move(d.id, slot > from ? slot - 1 : slot);
  };
  const [listMenu, setListMenu] = useState<{ x: number; y: number } | null>(null);

  const asking = pendingClose ? docs.find((d) => d.id === pendingClose.queue[0]) : undefined;
  const savingAs = saveAs ? docs.find((d) => d.id === saveAs) : undefined;

  const panelTabs: [string, string, boolean, () => void][] = [
    ["documents", "Documents", !settingsShown, () => actions.showDocuments(lastDoc.current)],
    ["settings", "Settings", settingsShown, () => actions.openView("settings")],
  ];
  const panelTabId = (t: string) => `right-tab-${projectId}-${t}`;
  // The keys in force for a new document (D-108): changed in Settings, or none.
  const newKeys = shortcutLabel("newDocument");

  return (
    <div className="documents" ref={rootRef} onKeyDown={onKeyDown}>
      <header
        className="panel__header panel__tabs"
        role="tablist"
        aria-label="Right panel"
        // The Documents window (TASK-000090) has no Settings tab.
        hidden={place === "window"}
      >
        {panelTabs.map(([t, label, selected, show], index) => (
          <button
            key={t}
            type="button"
            role="tab"
            id={panelTabId(t)}
            className="panel__tab"
            aria-selected={selected}
            aria-controls={`doc-panel-${projectId}`}
            tabIndex={selected ? 0 : -1}
            onClick={show}
            onKeyDown={(e) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              const [next, , , showNext] = panelTabs[(index + 1) % panelTabs.length]!;
              showNext();
              document.getElementById(panelTabId(next))?.focus();
            }}
          >
            {label}
            {t === "settings" && settingsDraft && (
              <span className="documents__dirty" title="Unsaved settings" />
            )}
          </button>
        ))}
      </header>
      <div className="documents__panel">
        {!settingsShown && (
          <div className="documents__bar">
            <div
              className="documents__tabs"
              role="tablist"
              aria-label="Open documents"
              onWheel={(e) => {
                // A vertical wheel scrolls the tab row sideways (F-USER-02).
                if (e.deltaX === 0 && e.deltaY !== 0) e.currentTarget.scrollLeft += e.deltaY;
              }}
            >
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
                      if (e.button !== 0) return;
                      drag.current = {
                        id: doc.id,
                        x: e.clientX,
                        pointer: e.pointerId,
                        moving: false,
                      };
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current;
                      if (!d || d.pointer !== e.pointerId) return;
                      if (!d.moving) {
                        if (Math.abs(e.clientX - d.x) < 5) return;
                        d.moving = true;
                        e.currentTarget.setPointerCapture?.(e.pointerId);
                      }
                      setDrop({ id: d.id, slot: slotAt(e.clientX) });
                    }}
                    onPointerUp={(e) => endDrag(e.clientX)}
                    onPointerCancel={() => endDrag(null)}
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
                      onClick={() => actions.activate(doc.id)}
                      // A double click keeps a preview tab (REQ-DOC-18).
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
                      {shown.marker && (
                        <span
                          className={`documents__decision documents__decision--${shown.marker}`}
                          aria-hidden="true"
                        />
                      )}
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
            {/* Right of the last tab, as a tab of its own (F14-05); it stays in view when the tabs scroll. */}
            <button
              type="button"
              className="documents__new"
              aria-label="New file"
              title={newKeys ? `New file (${newKeys})` : "New file"}
              onClick={() => actions.newUntitled()}
            >
              +
            </button>
            {/* At the row's end: every open tab in a list, and the last closed one back (T-INV-64, DOC-11). */}
            <button
              ref={listButton}
              type="button"
              className="documents__list"
              aria-label="List of open documents"
              aria-haspopup="menu"
              aria-expanded={listMenu !== null}
              title="List of open documents"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setListMenu({ x: r.right, y: r.bottom });
              }}
            >
              ▾
            </button>
            {/* The Documents window (TASK-000090): the same tabs in a window of their own. */}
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
            // A view that throws shows its error here; the tabs and the other documents keep working (T-INV-08).
            <ErrorBoundary key={active.id} area="This document's view">
              {/* The Documents window's editors have a minimap (TASK-000096). */}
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
                No open documents. Open a file in the Explorer
                {newKeys ? `, or press ${newKeys}` : ""}.
              </p>
            </div>
          )}
        </div>
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={[
            ...(docs.find((d) => d.id === menu.id)?.preview
              ? [{ label: "Keep open", onSelect: () => actions.pin(menu.id) }]
              : []),
            {
              label: "Close",
              // The keys act on the active tab (T-INV-64).
              hint: menu.id === activeId ? keysOf("closeDocument") : undefined,
              onSelect: () => void actions.requestClose([menu.id]),
            },
            {
              label: "Close others",
              // Settings is never closed by it: only the tab row counts (DOC-13).
              disabled: D.othersOf({ docs, activeId }, menu.id).length === 0,
              onSelect: () =>
                void actions.requestClose(D.othersOf(store.getState(), menu.id).map((d) => d.id)),
            },
            // "… to the left / right" include the tab itself (D-066).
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
            // Only a file that was read as text can take a backup's text (REQ-DOC-25).
            ...(isRestorable(docs.find((d) => d.id === menu.id))
              ? [{ label: "Restore backup…", onSelect: () => setRestoring(menu.id) }]
              : []),
            // The other place (TASK-000090): the tab goes there with its unsaved changes.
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
      {listMenu && (
        <ContextMenu
          x={listMenu.x}
          y={listMenu.y}
          label="Open documents"
          onClose={() => {
            setListMenu(null);
            // Escape or a click elsewhere: back to the button (a chosen tab takes the focus itself).
            setTimeout(() => {
              const now = document.activeElement;
              if (!now || now === document.body) listButton.current?.focus();
            }, 0);
          }}
          items={[
            ...row.map((d) => ({
              label: `${fullTitle(d)}${isDirtyTab(d) ? " (unsaved)" : ""}${
                d.id === activeId ? " (shown)" : ""
              }`,
              onSelect: () => {
                actions.activate(d.id);
                focusTab.current = d.id;
              },
            })),
            {
              label: "Reopen the last closed tab",
              hint: keysOf("reopenDocument"),
              disabled: closedCount === 0,
              onSelect: () => {
                actions.reopenClosed();
                keepFocus();
              },
            },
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
          onClose={() => {
            setRestoring(null);
            const id = restoringDoc.id;
            focusAfterDialog(() => tabRefs.current.get(id));
          }}
          onRestore={(text) => {
            const id = restoringDoc.id;
            // Edits the editor has not handed over yet would otherwise land on top of the restored text.
            actions.flushEdits();
            const doc = store.getState().docs.find((d) => d.id === id);
            if (!isRestorable(doc)) {
              services.notify(`${restoringDoc.title} cannot take the backup now.`);
              return;
            }
            actions.activate(id);
            actions.edit(id, text);
            const after = store.getState().docs.find((d) => d.id === id);
            services.notify(
              after && D.isDirty(after)
                ? `Loaded the backup into ${restoringDoc.title} as unsaved changes; Save writes it.`
                : `The backup is the same as ${restoringDoc.title} on disk.`,
            );
          }}
        />
      )}
      {asking && !savingAs && (
        <CloseQuestion
          key={asking.id}
          // A task document's held edits (T-TASK-g) are asked about by the tab's shown title.
          title={fullTitle(asking)}
          deleted={D.holdsUnsaved(asking) && !D.isDirty(asking)}
          onAnswer={(answer) => void actions.answerClose(answer)}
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
          // A file tab's "Save as…" (T-INV-65) starts at its own folder and name.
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

/**
 * "Reload from disk" (T-INV-65, DOC-28): the tab is checked against the file as the watcher would. A changed file
 * shows itself (reloaded, a conflict, deleted); when nothing changed, a notice says so.
 */
export async function reloadFromDisk(
  store: DocumentsStoreApi,
  id: string,
  notify: (text: string, level?: NoticeLevel) => void,
): Promise<void> {
  const before = store.getState().docs.find((d) => d.id === id);
  if (!before) return;
  const checked = await store.getState().recheck([id]);
  const after = store.getState().docs.find((d) => d.uid === before.uid);
  // A failed read is said by the check; a change shows in the tab (reloaded, a conflict, deleted).
  if (!after || checked.get(before.uid) !== true) return;
  if (after.sync !== before.sync || after.load !== before.load || after.sync.kind === "deleted")
    return;
  notify(
    D.isDirty(after)
      ? `${after.title} has not changed on disk; your unsaved changes are kept.`
      : `${after.title} is the same as on disk.`,
    "info",
  );
}

/** A file tab whose text is loaded and editable: a backup's text can replace it. */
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

function CloseQuestion({
  title,
  deleted,
  onAnswer,
}: {
  title: string;
  /** Deleted on disk, no edits: the tab holds the only copy (F-M4-R-07). */
  deleted: boolean;
  onAnswer(answer: "save" | "discard" | "cancel"): void;
}) {
  const saveRef = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => saveRef.current?.focus(), []);
  const titleId = useId(); // unique per dialog (F-M3-Q-09)
  return (
    <DialogCard
      modal
      tone="warning"
      titleId={titleId}
      title={
        deleted ? `${title} was deleted on disk. Save it again?` : `Save the changes to ${title}?`
      }
      onEscape={() => onAnswer("cancel")}
      actions={
        <>
          <DialogButton
            ref={saveRef}
            kind="accent"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              onAnswer("save");
            }}
          >
            Save
          </DialogButton>
          <DialogButton onClick={() => onAnswer("discard")}>Discard</DialogButton>
          <DialogButton onClick={() => onAnswer("cancel")}>Cancel</DialogButton>
        </>
      }
    />
  );
}

/**
 * The backup before a save failed (J15, D-144): the reason, and the one way past it — saving once without a backup,
 * after a question that says what that costs. Cancel (focused, Escape) keeps the unsaved changes.
 */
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
    <DialogCard
      modal
      tone="danger"
      title={`Save ${title} without a backup?`}
      onEscape={onCancel}
      actions={
        <>
          <DialogButton kind="danger" onClick={onSave}>
            Save without backup
          </DialogButton>
          <DialogButton autoFocus onClick={onCancel}>
            Cancel
          </DialogButton>
        </>
      }
    >
      <p>{message}</p>
      <p>
        If you save without a backup, the file on disk is overwritten and Kodare keeps no copy of
        what it held before: Restore backup cannot bring it back. This applies to this save only.
      </p>
    </DialogCard>
  );
}

/** What a tab shows: its title, tooltip and (a decision's) status marker. */
interface ShownTab {
  title: string;
  tooltip: string;
  marker: DecisionMarker;
  /** A decision's state in words ("waiting for you", "no longer exists"). */
  state: string | null;
}

/** A decision tab's title ("DEC-000012 · Title") and marker come from the project's decisions summary (T-M7-01); a
 * task tab's title ("TASK-000003 · Title") and status from its tasks summary (T-TASK-e); a pull request's ("#12 ·
 * Title") and a Jira issue's ("ABC-123 · Summary") once the document has read them (`remote`, T-INV-38, WA-23). */
export function shownTab(
  doc: D.Doc,
  summary: DecisionsSummary | null,
  tasks: TasksSummary | null = null,
  remote?: Readonly<Record<string, string>>,
): ShownTab {
  const view = D.viewOf(doc);
  const read = view !== null ? remoteTab(view, remote) : null;
  if (read) return { ...read, marker: null, state: null };
  const taskId = view !== null ? D.taskOf(view) : null;
  if (taskId !== null) {
    const entry = tasks?.entries.find((e) => e.id === taskId) ?? null;
    const title = entry?.title ? `${taskId} · ${entry.title}` : taskId;
    const gone = tasks !== null && !tasks.unavailable && entry === null;
    const state = gone ? "no longer exists" : entry ? STATUS_LABEL[entry.status] : null;
    return { title, tooltip: state ? `${title} — ${state}` : title, marker: null, state };
  }
  const decisionId = view !== null ? D.decisionOf(view) : null;
  if (decisionId === null)
    return { title: doc.title, tooltip: doc.title, marker: null, state: null };
  const entry = summary?.entries.find((e) => e.id === decisionId) ?? null;
  const title = decisionTitle(decisionId, entry);
  const marker = markerOf(entry);
  const gone = summary !== null && !summary.unavailable && entry === null;
  const state = gone ? "no longer exists" : marker && MARKER_TEXT[marker];
  return { title, tooltip: state ? `${title} — ${state}` : title, marker, state };
}

/** The tab's accessible name: the title, a decision's state, and whether it is a preview or has unsaved changes. */
function tabLabel(doc: D.Doc, shown: ShownTab, dirty = D.isDirty(doc)): string {
  if (dirty) return `${shown.title}, unsaved changes`;
  if (shown.state) return `${shown.title}, ${shown.state}`;
  return doc.preview ? `${shown.title}, preview` : shown.title;
}
