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
import { ContextMenu } from "../ContextMenu";
import { isLetter } from "../shortcuts";
import { focusAfterDialog } from "../Dialog";
import { DialogButton, DialogCard } from "../common/DialogCard";
import type { DocumentsServices } from "./DocumentsHost";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import type { EditorCache } from "./CodeView";
import { DocumentView } from "./DocumentView";
import { pruneEditors } from "./viewState";
import { RestoreBackupDialog } from "./RestoreBackupDialog";
import logoUrl from "../../../assets/brand/kodare-paths.svg";
import { DECISION_ICON, iconFor, iconNamed, JIRA_ICON, PULL_REQUEST_ICON } from "../explorer/icons";
import { SaveDialog } from "./SaveDialog";
import { TrustNotice } from "./TrustNotice";
import { DraftRecovery } from "./DraftRecovery";
import {
  decisionTitle,
  MARKER_TEXT,
  markerOf,
  NO_DECISIONS,
  type DecisionMarker,
} from "../../state/decisions";
import type { DecisionsSummary } from "../../ipc/types";

export interface DocumentsPanelProps {
  projectId: string;
  store: DocumentsStoreApi;
  services: DocumentsServices;
}

const NO_SETTINGS = createGlobalSettingsStore();

/** What a tab shows before its title (F14-17): Jira, Settings, an agent's output, or the file's type icon. */
function tabIcon(doc: D.Doc): string {
  if (doc.kind === "view") {
    const view = D.viewOf(doc) ?? "";
    if (view === "settings") return iconNamed("settings");
    if (view.startsWith("jira:")) return JIRA_ICON;
    if (view.startsWith("github:")) return PULL_REQUEST_ICON;
    if (view.startsWith("decision:") || view === D.DECISION_HISTORY_VIEW) return DECISION_ICON;
    return iconNamed("console");
  }
  return iconFor(doc.path ?? doc.title, "file");
}

export function DocumentsPanel({ projectId, store, services }: DocumentsPanelProps) {
  const docs = useStore(store, (s) => s.docs);
  const activeId = useStore(store, (s) => s.activeId);
  const pendingClose = useStore(store, (s) => s.pendingClose);
  const saveAs = useStore(store, (s) => s.saveAs);
  const backupFailed = useStore(store, (s) => s.backupFailed);
  // The Settings tab's unsaved choices (one draft for the app, F-M9-A-01): shown on its tab like a dirty file.
  const settingsDraft = useStore(
    services.settingsView?.store ?? NO_SETTINGS,
    (s) => s.widgetsDraft !== null,
  );
  const drafts = services.drafts?.(projectId);
  // Decision tabs' titles and status markers (T-M7-01).
  const decisionsOfProject = useStore(
    services.decisions ?? NO_DECISIONS,
    (s) => s.byProject[projectId],
  );
  const decisionSummary = decisionsOfProject?.kind === "ready" ? decisionsOfProject.summary : null;
  const actions = store.getState();
  const active = docs.find((d) => d.id === activeId) ?? null;
  const settingsShown = active !== null && D.isSettings(active);
  // The documents' tab row: Settings is the panel's own tab (D-095).
  const row = D.fileTabs({ docs });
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

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Ctrl+S saves the active document (only while focus is in Documents; in a terminal Ctrl+S is the shell's).
    if (e.ctrlKey && !e.shiftKey && !e.altKey && isLetter(e, "s")) {
      e.preventDefault();
      if (active && !e.repeat) void actions.save(active.id);
    }
  };

  // Tab bar keyboard (WAI-ARIA tabs, F-T-M3-07-07): arrows / Home / End move and activate, Delete closes,
  // the context menu key or Shift+F10 opens "Close / Close others".
  const onTabKey = (e: KeyboardEvent<HTMLDivElement>, doc: D.Doc) => {
    const i = row.indexOf(doc);
    const to = (j: number) => {
      const next = row[(j + row.length) % row.length];
      if (!next) return;
      actions.activate(next.id);
      tabRefs.current.get(next.id)?.focus();
    };
    if (e.key === "ArrowRight") to(i + 1);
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

  const asking = pendingClose ? docs.find((d) => d.id === pendingClose.queue[0]) : undefined;
  const savingAs = saveAs ? docs.find((d) => d.id === saveAs) : undefined;

  const panelTabs: [string, string, boolean, () => void][] = [
    ["documents", "Documents", !settingsShown, () => actions.showDocuments(lastDoc.current)],
    ["settings", "Settings", settingsShown, () => actions.openView("settings")],
  ];
  const panelTabId = (t: string) => `right-tab-${projectId}-${t}`;

  return (
    <div className="documents" onKeyDown={onKeyDown}>
      <header className="panel__header panel__tabs" role="tablist" aria-label="Right panel">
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
        {services.trust && <TrustNotice projectId={projectId} trust={services.trust} />}
        {drafts && <DraftRecovery drafts={drafts} />}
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
              {row.map((doc) => {
                const shown = shownTab(doc, decisionSummary);
                return (
                  <div
                    key={doc.id}
                    className={`documents__tab${doc.id === activeId ? " documents__tab--active" : ""}${
                      doc.preview ? " documents__tab--preview" : ""
                    }`}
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
                      aria-label={tabLabel(doc, shown)}
                      tabIndex={doc.id === activeId ? 0 : -1}
                      className="documents__tab-label"
                      title={doc.path === null ? shown.tooltip : shownPath(doc.path)}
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
                      {D.isDirty(doc) && <span className="documents__dirty" aria-hidden="true" />}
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
                      aria-label={`Close ${shown.title}`}
                      title={`Close ${shown.title}`}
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
              title="New file (Ctrl+N)"
              onClick={() => actions.newUntitled()}
            >
              +
            </button>
          </div>
        )}
        <div
          className="documents__body"
          role="tabpanel"
          id={`doc-panel-${projectId}`}
          aria-labelledby={
            active ? (settingsShown ? panelTabId("settings") : tabId(active)) : undefined
          }
        >
          {active ? (
            <DocumentView
              key={active.id}
              projectId={projectId}
              doc={active}
              cache={editors}
              store={store}
              services={services}
            />
          ) : (
            <div className="documents__empty">
              <img className="documents__logo" src={logoUrl} alt="" width={96} height={96} />
              <p>No open documents. Open a file in the Explorer, or press Ctrl+N.</p>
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
            { label: "Close", onSelect: () => void actions.requestClose([menu.id]) },
            {
              label: "Close others",
              disabled: docs.length < 2,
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
              disabled: !D.tabsOf({ docs, activeId }, menu.id, side).some(D.holdsUnsaved),
              onSelect: () => void saveAll(store, D.tabsOf(store.getState(), menu.id, side)),
            })),
            // Only a file that was read as text can take a backup's text (REQ-DOC-25).
            ...(isRestorable(docs.find((d) => d.id === menu.id))
              ? [{ label: "Restore backup…", onSelect: () => setRestoring(menu.id) }]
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
          title={asking.title}
          deleted={!D.isDirty(asking)}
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
          services={services}
          onSave={(path) => actions.saveUntitledAs(savingAs.id, path)}
          onCancel={() => actions.cancelSaveAs()}
        />
      )}
    </div>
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

/**
 * "Save all" (D-066): writes the dirty file tabs of `tabs` one after another (a failed one says so and the rest are
 * still saved); then the first dirty untitled one opens the save dialog, as Ctrl+S on it does.
 */
export async function saveAll(store: DocumentsStoreApi, tabs: readonly D.Doc[]): Promise<void> {
  // The close questions' rules (saveMany, F-M4-A-05).
  const results = await store.getState().saveMany(tabs.map((d) => d.id));
  const untitled = tabs.find((d) => results.get(d.id) === "needsPath");
  if (untitled) await store.getState().save(untitled.id);
}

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

/** A decision tab's title ("DEC-000012 · Title") and marker come from the project's decisions summary (T-M7-01). */
export function shownTab(doc: D.Doc, summary: DecisionsSummary | null): ShownTab {
  const view = D.viewOf(doc);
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
function tabLabel(doc: D.Doc, shown: ShownTab): string {
  if (D.isDirty(doc)) return `${shown.title}, unsaved changes`;
  if (shown.state) return `${shown.title}, ${shown.state}`;
  return doc.preview ? `${shown.title}, preview` : shown.title;
}
