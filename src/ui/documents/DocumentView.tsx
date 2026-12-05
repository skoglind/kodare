// One document's content by kind and mode. Text is shown in CodeMirror (CodeView.tsx), CSV also as a table
// (CsvTable.tsx), `.log` files in View without ANSI sequences; images in ImageView.tsx, PDFs in PdfView.tsx; binary
// and too large files get an explanation and "Show in file manager" (REQ-DOC-09..11, -13, T-INV-63); text that is
// not UTF-8 is shown read-only with its encoding named (DEC-000015 `encodings`).
import { JiraIssueView } from "./JiraIssueView";
import { PullRequestView } from "./PullRequestView";
import { DecisionView, type DecisionLinks } from "./decision/DecisionView";
import { DecisionHistory } from "./decision/DecisionHistory";
import { NO_DECISIONS } from "../../state/decisions";
import { NO_TASKS } from "../../state/tasks";
import { TaskView } from "./task/TaskView";
import { SettingsView } from "../settings/SettingsView";
import { PdfView } from "./PdfView";
import { useFormatted } from "./format/useFormatted";
import { tabView, VIEW_VARIANTS, variantKey, type ViewVariant } from "./viewState";
import { HtmlView } from "./HtmlView";
import { adviceText, LargeFileActions, toolFor } from "./LargeFileAdvice";
import { useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { RootKind, TextEncoding } from "../../ipc/types";
import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { isLog, stripAnsi, viewColumn } from "./ansi";
import { CodeView, type EditorCache, type EditorCommands } from "./CodeView";
import {
  DocumentsPlace,
  editorPrefsStore,
  indentChoiceOf,
  tabWidthOf,
  wrapsByDefault,
} from "./editorPrefs";
import {
  detectIndentation,
  indentationLabel,
  indentSourceLabel,
  withEditorConfig,
  type IndentSetting,
} from "./indentation";
import { useEditorConfig } from "./useEditorConfig";
import {
  applyEditorConfig,
  charsetNote,
  describeRules,
  whitespaceRules,
} from "../../state/whitespace";
import { languageOf } from "./languages";
import { CsvTable } from "./CsvTable";
import { SettingsFileView } from "./SettingsFileView";
import { CSV_DELIMITERS, sniffDelimiter } from "./csv";
import { ImageView } from "./ImageView";
import { lineText } from "./lines";
import { MarkdownPreview, PREVIEW_MAX_CHARS } from "./markdown/MarkdownPreview";
import { WysiwygPreview } from "./markdown/wysiwyg/WysiwygPreview";
import { toggleTask } from "./markdown/tasks";
import { defaultTreeState } from "./tree/model";
import { FORMAT_NAMES, parseStructured, treeFormatOf } from "./tree/parse";
import { TreeView } from "./tree/TreeView";
import { DiffView } from "./DiffView";
import { CommitView } from "./CommitView";
import { HistoryView } from "./HistoryView";
import { CompareView } from "./CompareView";
import { useBlame } from "./useBlame";
import { ProtocolFileNote } from "./decision/ProtocolFileNote";
import type { DocumentsServices } from "./DocumentsHost";
import { isTrusted, NO_TRUST } from "../../state/projectTrust";

export interface DocumentViewProps {
  projectId: string;
  /** Kept editor states of this panel's documents. */
  cache: EditorCache;
  doc: D.Doc;
  store: DocumentsStoreApi;
  services: DocumentsServices;
  /** Opens "Restore backup…" for this document (REQ-DOC-25); the settings view offers it (REQ-DOC-24). */
  onRestoreBackup?: () => void;
}

const MIB = 1024 * 1024;
const size = (bytes: number) =>
  bytes >= MIB ? `${(bytes / MIB).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

/** How a text's encoding is named when the file is not UTF-8 (T-INV-63, DOC-08). */
const ENCODING_NAMES: Record<TextEncoding, string> = {
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "utf-8-invalid": "UTF-8 with invalid bytes",
  "windows-1252": "Windows-1252 (Latin-1)",
};

/** Text up to this size (its file's bytes) is small enough for the tree, as the editable limit (5 MiB). */
const TREE_MAX_BYTES = 5 * MIB;

export function DocumentView(props: DocumentViewProps) {
  const { doc, store } = props;
  // The comparison with the disk (T-INV-65, DOC-17) takes the document's place while it is shown.
  const texts = doc.compare ? D.compareTexts(doc) : null;
  const editable =
    doc.load.status === "loaded" && doc.load.content.kind === "text" && doc.load.content.editable;
  return (
    <div className="documents__view">
      <SaveErrorBanner doc={doc} store={store} />
      <SyncBanner doc={doc} store={store} />
      {texts ? (
        <CompareView
          title={doc.title}
          disk={texts.disk}
          mine={texts.mine}
          conflict={doc.sync.kind === "conflict"}
          onClose={() => store.getState().compare(doc.id, false)}
          onOpenLine={(line) => {
            store.getState().compare(doc.id, false);
            store.getState().open(doc.path ?? doc.id, {
              goto: { line },
              ...(editable ? { mode: "edit" } : {}),
              root: doc.root,
            });
          }}
        />
      ) : (
        <DocumentContent {...props} />
      )}
    </div>
  );
}

/**
 * The last save of the tab failed (T-INV-65, DOC-16): why, and "Save as…" to put the text in another file (a folder
 * deleted under it, no write access, a read-only AI workspace). The notice says it too; this stays with the tab until
 * a save succeeds or it is dismissed.
 */
function SaveErrorBanner({ doc, store }: { doc: D.Doc; store: DocumentsStoreApi }) {
  if (doc.saveError === undefined) return null;
  const actions = store.getState();
  return (
    <div className="documents__sync documents__sync--danger" role="alert">
      <span>
        Could not save {doc.title}: {doc.saveError.replace(/\.$/, "")}. Your text is only in this
        tab.
      </span>
      {D.isEditableText(doc) && (
        <button type="button" onClick={() => actions.requestSaveAs(doc.id)}>
          Save as…
        </button>
      )}
      <button type="button" onClick={() => actions.dismissSaveError(doc.id)}>
        Dismiss
      </button>
    </div>
  );
}

/**
 * File sync (T-M4-04, AC-M4-03, -04, -06): "Reloaded from disk" for a moment; a conflict's choices (view the disk
 * version, overwrite it with mine, discard mine — the last two confirmed); a deleted file's Save (recreate) and Close.
 */
function SyncBanner({ doc, store }: { doc: D.Doc; store: DocumentsStoreApi }) {
  const [confirm, setConfirm] = useState<"overwrite" | "discard" | null>(null);
  const titleId = useId();
  // Focus goes back to the button that asked (F-T-M4-04-13).
  const opener = useRef<HTMLButtonElement | null>(null);
  const ask = (which: "overwrite" | "discard", button: HTMLButtonElement) => {
    opener.current = button;
    setConfirm(which);
  };
  // After the dialog is gone: while it is open it keeps the focus (Dialog.tsx).
  const refocus = useRef(false);
  useEffect(() => {
    if (confirm === null && refocus.current) {
      refocus.current = false;
      opener.current?.focus();
    }
  }, [confirm]);
  const answered = () => {
    refocus.current = true;
    setConfirm(null);
  };
  const actions = store.getState();
  const sync = doc.sync;
  if (sync.kind === "synced") return null;
  if (sync.kind === "reloaded") {
    return (
      <p className="documents__sync documents__sync--info" role="status">
        Reloaded from disk
      </p>
    );
  }
  if (sync.kind === "deleted") {
    return (
      <div className="documents__sync documents__sync--warning" role="alert">
        <span>{doc.title} was deleted on disk.</span>
        {/* Only editable text can be written back (F-T-M4-04-12). */}
        {D.isEditableText(doc) && (
          <>
            <button type="button" onClick={() => void actions.save(doc.id)}>
              Save (recreate)
            </button>
            {/* Its folder may be gone too: Save (recreate) then fails (T-INV-65, DOC-16). */}
            <button type="button" onClick={() => actions.requestSaveAs(doc.id)}>
              Save as…
            </button>
          </>
        )}
        {/* The banner is the question for the text it still holds; edits on top are still asked about. */}
        <button
          type="button"
          onClick={() =>
            D.isDirty(doc) ? void actions.requestClose([doc.id]) : actions.closeAnswered(doc.id)
          }
        >
          Close
        </button>
      </div>
    );
  }
  const diskIsText = sync.disk.kind === "text";
  return (
    <>
      <div className="documents__sync documents__sync--warning" role="alert">
        <span>
          {doc.title} changed on disk while you have unsaved changes. Saving is blocked until you
          choose.
          {!diskIsText && " The file on disk is no longer text that can be shown."}
        </span>
        {/* Compare first: choosing blind is what the comparison is for (T-INV-65, DOC-17). */}
        {diskIsText && (
          <button
            type="button"
            aria-pressed={!!doc.compare}
            onClick={() => actions.compare(doc.id, !doc.compare)}
          >
            Compare
          </button>
        )}
        {diskIsText && (
          <button type="button" onClick={() => actions.viewDisk(doc.id, !sync.viewing)}>
            {sync.viewing ? "Back to my version" : "View disk version"}
          </button>
        )}
        <button type="button" onClick={(e) => ask("overwrite", e.currentTarget)}>
          Overwrite disk with mine…
        </button>
        <button type="button" onClick={(e) => ask("discard", e.currentTarget)}>
          Discard mine and reload…
        </button>
        {/* Keeps both: mine in another file, the tab then shows that one (T-INV-65). */}
        {D.isEditableText(doc) && (
          <button type="button" onClick={() => actions.requestSaveAs(doc.id)}>
            Save mine as…
          </button>
        )}
      </div>
      {/* Outside the alert, so opening it does not announce the banner again (F-T-M4-04-13). */}
      {confirm && (
        <DialogCard
          modal
          tone="danger"
          titleId={titleId}
          title={
            confirm === "overwrite"
              ? `Overwrite ${doc.title} on disk with your version? The other changes are lost.`
              : `Discard your changes to ${doc.title} and load the version on disk?`
          }
          onEscape={answered}
          actions={
            <>
              <DialogButton
                kind="danger"
                onClick={() => {
                  const which = confirm;
                  setConfirm(null);
                  if (which === "overwrite") void actions.overwriteDisk(doc.id);
                  else actions.discardMine(doc.id);
                }}
              >
                {confirm === "overwrite" ? "Overwrite" : "Discard mine"}
              </DialogButton>
              {/* The safe answer has the focus: Enter does not destroy anything. */}
              <DialogButton autoFocus onClick={answered}>
                Cancel
              </DialogButton>
            </>
          }
        />
      )}
    </>
  );
}

/** What a decision tab opens (T-M7-03): project files in Documents at the line (the backend's path guard checks the
 * path), other decisions and the history as tabs, external links after the view's question. */
function decisionLinks(store: DocumentsStoreApi, services: DocumentsServices): DecisionLinks {
  return {
    openFile: (path, line) =>
      store.getState().open(path, line !== null ? { goto: { line } } : { preview: true }),
    openDecision: (id) => store.getState().openView(D.decisionViewOf(id)),
    openHistory: () => store.getState().openView(D.DECISION_HISTORY_VIEW),
    openUrl: (url) => services.ipc.openUrl(url),
    notify: services.notify,
  };
}

function DocumentContent({
  projectId,
  doc,
  store,
  services,
  cache,
  onRestoreBackup,
}: DocumentViewProps) {
  const load = doc.load;
  // A PDF has no lines: a "go to line" that reached it is done (F-T-M4-14-10), once it is shown (F-M4-Q-03).
  const pdfGoto =
    !!doc.goto && load.status === "loaded" && load.content.kind === "image" && D.isPdf(doc.title);
  useEffect(() => {
    if (pdfGoto) store.getState().gotoDone(doc.id);
  }, [pdfGoto, store, doc.id]);
  const jiraKey = doc.kind === "view" ? D.jiraKeyOf(D.viewOf(doc)!) : null;
  if (jiraKey !== null)
    return (
      <JiraIssueView
        projectId={projectId}
        issueKey={jiraKey}
        services={services.jira}
        openIssue={(key) => store.getState().openView(`jira:${key}`)}
      />
    );
  const pr = doc.kind === "view" ? D.githubPrOf(D.viewOf(doc)!) : null;
  if (pr !== null)
    return (
      <PullRequestView
        projectId={projectId}
        repo={pr.repo}
        number={pr.number}
        services={services.github}
        openFile={(path, line) =>
          store.getState().open(path, line !== null ? { goto: { line } } : { mode: "edit" })
        }
        openCommit={(hash) => store.getState().openView(D.commitView(hash))}
      />
    );
  const decisionId = doc.kind === "view" ? D.decisionOf(D.viewOf(doc)!) : null;
  if (decisionId !== null)
    return (
      <DecisionView
        projectId={projectId}
        decisionId={decisionId}
        decisions={services.decisions ?? NO_DECISIONS}
        links={decisionLinks(store, services)}
        answering={services.decisionAnswering}
      />
    );
  const taskId = doc.kind === "view" ? D.taskOf(D.viewOf(doc)!) : null;
  if (taskId !== null)
    return (
      <TaskView
        projectId={projectId}
        taskId={taskId}
        tasks={services.tasks ?? NO_TASKS}
        links={{ openUrl: (url) => services.ipc.openUrl(url), notify: services.notify }}
      />
    );
  if (doc.kind === "view" && D.viewOf(doc) === D.DECISION_HISTORY_VIEW)
    return (
      <DecisionHistory
        projectId={projectId}
        decisions={services.decisions ?? NO_DECISIONS}
        openDecision={(id) => store.getState().openView(D.decisionViewOf(id))}
      />
    );
  // A file's change without its document (a deleted file, T-INV-33, WA-04).
  const diffPath = doc.kind === "view" ? D.gitDiffPathOf(D.viewOf(doc)!) : null;
  if (diffPath !== null)
    return (
      <div className="documents__text">
        <DiffView
          projectId={projectId}
          path={diffPath}
          version=""
          dirty={false}
          gitDiff={services.ipc.gitDiff}
          gitChanges={services.gitChanges}
        />
      </div>
    );
  // A commit and a file's or folder's history (T-INV-36).
  const commitHash = doc.kind === "view" ? D.commitOf(D.viewOf(doc)!) : null;
  if (commitHash !== null)
    return (
      <CommitView
        projectId={projectId}
        hash={commitHash}
        services={{
          gitCommit: services.ipc.gitCommit,
          gitCommitDiff: services.ipc.gitCommitDiff,
          copy: (text) => services.ipc.clipboardWrite("clipboard", text),
          openUrl: services.ipc.openUrl,
          notify: services.notify,
          gitChanges: services.gitChanges,
        }}
        openFile={(path, line) =>
          store.getState().open(path, line !== null ? { goto: { line } } : { preview: true })
        }
        openCommit={(hash) => store.getState().openView(D.commitView(hash))}
        openHistory={(path) => store.getState().openView(D.gitHistoryView(path))}
      />
    );
  const historyPath = doc.kind === "view" ? D.gitHistoryPathOf(D.viewOf(doc)!) : null;
  if (historyPath !== null)
    return (
      <HistoryView
        projectId={projectId}
        path={historyPath}
        services={{
          gitHistory: services.ipc.gitHistory,
          gitChanges: services.gitChanges,
          copy: (text) => services.ipc.clipboardWrite("clipboard", text),
          notify: services.notify,
        }}
        openCommit={(hash) => store.getState().openView(D.commitView(hash))}
      />
    );
  if (doc.kind === "view")
    return services.settingsView ? (
      <SettingsView services={services.settingsView} projectId={projectId} />
    ) : (
      <p className="documents__note">Settings are not available here.</p>
    );
  if (load.status === "loading") return <p className="documents__note">Loading…</p>;
  if (load.status === "error") {
    return (
      <p className="documents__note" role="alert">
        Could not open {doc.title}: {load.message}
      </p>
    );
  }
  const content = load.content;
  switch (content.kind) {
    case "binary":
    case "tooLarge": {
      const path = doc.path;
      // The way on (T-INV-63, DOC-08): the file in the system's file manager, where another program can open it.
      const reveal = () =>
        path !== null &&
        void services.ipc
          .revealInFileManager(projectId, path, ...D.rootArg(doc.root))
          .catch((e: unknown) =>
            services.notify(`Could not show ${doc.title}: ${toIpcError(e).message}`),
          );
      const note = (
        <div className="documents__unshown">
          <p className="documents__note">
            {content.kind === "binary"
              ? `${doc.title} looks like a binary file (${size(content.size)}) and is not shown.`
              : // Kodare opens nothing larger; it names a better tool (TASK-000098, DEC-000049).
                `${doc.title} is too large to show (${size(content.size)}). ${adviceText(toolFor(doc.title), doc.title, false)}`}
          </p>
          {path !== null && (
            <p className="documents__note-actions">
              {content.kind === "tooLarge" ? (
                <LargeFileActions
                  projectId={projectId}
                  doc={doc}
                  tool={toolFor(doc.title)}
                  services={services}
                  reveal
                />
              ) : (
                <button type="button" className="documents__notice-action" onClick={reveal}>
                  Show in file manager
                </button>
              )}
            </p>
          )}
        </div>
      );
      // An SVG read as text keeps its modes, so Image stays reachable (F-T-M3-11-05).
      return D.isSvg(doc.title) ? (
        <div className="documents__text">
          <div className="documents__bar">
            <ModeBar doc={doc} store={store} editable={false} />
          </div>
          {note}
        </div>
      ) : (
        note
      );
    }
    case "image":
      if (D.isPdf(doc.title) && doc.path !== null) {
        const path = doc.path;
        return (
          <PdfView
            projectId={projectId}
            tabKey={D.editorKey(doc)}
            path={path}
            title={doc.title}
            version={content}
            readBytes={readBytesOf(services, doc.root)}
            savedAt={doc.scrollTop}
            onPlace={(at) => store.getState().setScroll(doc.id, at)}
            openExternal={() =>
              // The page commands serve the project root only (T-M5-02).
              doc.root !== "project"
                ? services.notify(NOT_IN_AIWS)
                : void services.ipc
                    .pageOpenExternal(projectId, path)
                    .catch((e: unknown) =>
                      services.notify(`Could not open ${doc.title}: ${toIpcError(e).message}`),
                    )
            }
          />
        );
      }
      if (doc.path === null) return null;
      return (
        <ImageView
          projectId={projectId}
          tabKey={D.editorKey(doc)}
          path={doc.path}
          title={doc.title}
          mime={content.mime}
          fileSize={size(content.size)}
          version={content}
          readBytes={readBytesOf(services, doc.root)}
          // An SVG keeps its modes, in the image's bar (DOC-13: one bar for the document's controls).
          modes={
            D.isSvg(doc.title) ? <ModeBar doc={doc} store={store} editable={false} /> : undefined
          }
        />
      );
    case "text":
      return (
        <TextView
          projectId={projectId}
          doc={doc}
          editable={content.editable}
          readOnlyFile={!!content.readOnly}
          decision={content.decision}
          encoding={content.encoding}
          truncated={content.truncated}
          store={store}
          cache={cache}
          services={services}
          onRestoreBackup={onRestoreBackup}
        />
      );
  }
}

/** The modes a document offers (D.modesOfDoc: an untitled one Edit only); the first is the default (D.defaultMode). */
export function modesOf(doc: Pick<D.Doc, "kind" | "title">): { mode: D.DocMode; label: string }[] {
  return D.modesOfDoc(doc).map((mode) => ({ mode, label: MODE_LABELS[mode] ?? mode }));
}

const MODE_LABELS: Record<string, string> = {
  preview: "Preview",
  edit: "Edit",
  view: "View",
  table: "Table",
  settings: "Settings",
  image: "Image",
  tree: "Tree",
  rendered: "Rendered",
  diff: "Diff",
};

/** The mode buttons of a document. */
function ModeBar({
  doc,
  store,
  editable,
  decision,
}: {
  doc: D.Doc;
  store: DocumentsStoreApi;
  editable: boolean;
  /** A decision protocol file: read-only for that reason (T-M6-08). */
  decision?: string;
}) {
  const modes = modesOf(doc);
  const mode = modes.some((m) => m.mode === doc.mode) ? doc.mode : modes[0]!.mode;
  const dirty = D.isDirty(doc);
  const content = doc.load.status === "loaded" ? doc.load.content : null;
  const kind = content?.kind ?? null;
  const encoding = content?.kind === "text" ? content.encoding : undefined;
  // Why a mode is unavailable, from what was read (F-M3-Q-11).
  const reason = (m: D.DocMode) =>
    m === "edit" && !editable
      ? kind === "image"
        ? undefined
        : kind === "text"
          ? decision !== undefined
            ? "Decision files are read-only: answer in the decision view"
            : encoding !== undefined
              ? `Read-only: encoded as ${ENCODING_NAMES[encoding]}; Kodare saves UTF-8 only`
              : "Too large to edit (over 5 MB)"
          : kind === null
            ? "Loading…"
            : "Not editable: the file is not shown as text"
      : m === "image" && dirty
        ? "Save or discard the changes first"
        : undefined;
  // One mode (an untitled document: Edit, DOC-13) is nothing to choose.
  if (modes.length < 2) return null;
  return (
    <div className="documents__modes" role="group" aria-label="Mode">
      {modes.map(({ mode: m, label }) => (
        <button
          key={m}
          type="button"
          aria-pressed={mode === m}
          disabled={reason(m) !== undefined}
          title={reason(m)}
          onClick={() => store.getState().setMode(doc.id, m)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** How much of a text the indentation is found from (indentation.ts looks at no more). */
const INDENT_SAMPLE = 64 * 1024;

/** JavaScript files, formatted in View (REQ-DOC-22). */
export const isJs = (name: string): boolean => /\.(js|mjs|cjs|jsx)$/i.test(name);

function TextView({
  projectId,
  doc,
  editable: fileEditable,
  readOnlyFile,
  decision,
  encoding,
  truncated,
  store,
  cache,
  services,
  onRestoreBackup,
}: {
  projectId: string;
  doc: D.Doc;
  editable: boolean;
  /** The user may not write the file: editing waits for "Edit anyway", asked once per tab (T-INV-04, DOC-15). */
  readOnlyFile: boolean;
  /** Set for a decision protocol file (its decision ID): read-only with a way to its decision view (T-M6-08). */
  decision?: string;
  /** Set when the file is not UTF-8 (T-INV-63): read-only, the notice names the encoding. */
  encoding?: TextEncoding;
  /** Set when only the file's head is shown (over 50 MiB; T-INV-71, STAB-20): the file's size. */
  truncated?: number;
  store: DocumentsStoreApi;
  cache: EditorCache;
  services: DocumentsServices;
  onRestoreBackup?: () => void;
}) {
  const actions = store.getState();
  const [editAnyway, setEditAnyway] = useState(
    () => !!tabView(projectId, D.editorKey(doc)).editReadOnly,
  );
  // A read-only file stays read-only in the tab until the user says to edit it anyway (DEC-000015 `readonly_files`).
  const lockedReadOnly = fileEditable && readOnlyFile && !editAnyway;
  const editable = fileEditable && !lockedReadOnly;
  const modes = modesOf(doc);
  const chosen = modes.some((m) => m.mode === doc.mode) ? doc.mode : modes[0]!.mode;
  const focusRequest = useStore(store, (s) => s.focusRequest);
  // The user trusts the project (D-135): its HTML pages run on open.
  const trusted = useStore(services.trust ?? NO_TRUST, (s) => isTrusted(s.byProject[projectId]));
  // What is on disk for every open document of the project: the rendered HTML view loads its page again when it, or
  // an open stylesheet or script it uses, is saved or changes on disk (AC-M4-18). Other files: its Reload button.
  const diskVersions = useStore(store, (s) =>
    s.docs
      // Only what a page loads (its HTML, stylesheets, scripts, SVG): other documents never reload it (F-T-M4-12-08).
      .filter((d) => /\.(html?|css|m?js|svg)$/i.test(d.title))
      .map(
        (d) =>
          `${d.id}=${
            d.load.status === "loaded" && d.load.content.kind === "text"
              ? `${d.load.content.baseline.mtimeNs}:${d.load.content.baseline.size}`
              : ""
          }`,
      )
      // One line per document, its id first: the view can tell which file changed (RV-07, `pageChanged`).
      .join("\n"),
  );
  const text = D.currentText(doc);
  // A log in View: without ANSI sequences, read-only (REQ-DOC-11); Edit edits the file as it is. The View is derived:
  // it never hands text back (F-T-M3-10-01/-02). Its lines are the file's lines (lines.ts), so the scroll position
  // needs no mapping; a hit's columns are mapped to the stripped text (F-T-M3-10-05).
  // Conflict: the disk version, read-only, while the user looks at it (AC-M4-04).
  const disk =
    doc.sync.kind === "conflict" && doc.sync.viewing && doc.sync.disk.kind === "text"
      ? doc.sync.disk.text
      : null;
  // The tree (REQ-DOC-19, -21), parsed from what is shown, so it follows edits and reloads. A file over 5 MB (read-only)
  // or one that does not parse is shown as text in View, with a notice naming the line.
  const treeText = disk ?? text;
  // Not editable because it is a decision file, or not UTF-8 up to 5 MiB, is still small enough for the tree.
  const small =
    editable ||
    decision !== undefined ||
    (encoding !== undefined &&
      doc.load.status === "loaded" &&
      doc.load.content.kind === "text" &&
      doc.load.content.baseline.size <= TREE_MAX_BYTES);
  const parsed = useMemo(
    () => (chosen === "tree" && small ? parseStructured(doc.title, treeText) : null),
    [chosen, small, doc.title, treeText],
  );
  const treeFailed = chosen === "tree" && (parsed === null || !parsed.ok);
  const mode = treeFailed ? "view" : chosen;
  const editing = mode === "edit" && editable;
  const logView = isLog(doc.title) && mode === "view" && disk === null;
  const shown = useMemo(
    () => (disk !== null ? disk : logView ? stripAnsi(text) : text),
    [disk, logView, text],
  );
  // JavaScript in View is shown formatted (REQ-DOC-22, D-059); "As written" per tab, and always for a "go to line",
  // whose lines are the file's.
  const jsView = isJs(doc.title) && mode === "view" && disk === null && !!services.formatJs;
  const tabKey = D.editorKey(doc);
  const [asWritten, setAsWrittenState] = useState(() => !!tabView(projectId, tabKey).asWritten);
  const chooseAsWritten = (on: boolean) => {
    tabView(projectId, tabKey).asWritten = on;
    setAsWrittenState(on);
  };
  useEffect(() => {
    if (jsView && doc.goto && !asWritten) chooseAsWritten(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jsView, doc.goto]);
  const wantFormatted = jsView && !asWritten && !doc.goto;
  const formatted = useFormatted(projectId, tabKey, wantFormatted ? text : null, services.formatJs);
  // While a change is formatted, the previous result stays (with a note).
  const formattedText =
    formatted.status === "ok"
      ? formatted.text
      : formatted.status === "pending"
        ? formatted.previous
        : null;
  const showFormatted = wantFormatted && formattedText !== null;
  // Which text the editor shows (F-M4-Q-04): the disk version, a log's View, the formatted View or the file itself.
  const variant: ViewVariant =
    disk !== null ? "disk" : logView ? "log" : showFormatted ? "formatted" : "text";
  const own = VIEW_VARIANTS[variant].own;
  // Line numbers, with the fold markers, in Edit and in View: every file whose text is shown as text (the user,
  // 2026-12-02, TASK-000101; reverses D-060's "Edit only"). Rendered views (preview, image, tree, table, page) have
  // none. The formatted JavaScript View has none either: its lines are not the file's (D-059).
  const numbered = (mode === "edit" || mode === "view") && variant !== "formatted";
  // Inline blame on the caret's line where the editor shows the file's own lines (Edit; D-097). It stays out of View,
  // which got its line numbers back (TASK-000101): View is for reading. A file the tree cannot show keeps it.
  // `documents.inlineBlame` off: no blame is read (T-INV-35, WA-08).
  const blamed = mode === "edit" || treeFailed;
  const blameOn = useStore(editorPrefsStore, (s) => s.inlineBlame);
  const blame = useBlame({
    projectId,
    // Git covers the project only: no blame for a file of the AI workspace outside it (T-M5-02).
    path: doc.root === "project" ? doc.path : null,
    enabled: blameOn && blamed && variant === "text" && doc.load.status === "loaded",
    version:
      doc.load.status === "loaded" && doc.load.content.kind === "text"
        ? `${doc.load.content.baseline.mtimeNs}:${doc.load.content.baseline.size}`
        : "",
    text,
    dirty: D.isDirty(doc),
    gitBlame: services.ipc.gitBlame,
    gitChanges: services.gitChanges,
  });
  const goto = useMemo(() => {
    if (!logView || !doc.goto?.range) return doc.goto;
    const raw = lineText(text, doc.goto.line - 1);
    const [a, b] = doc.goto.range;
    return { ...doc.goto, range: [viewColumn(raw, a), viewColumn(raw, b)] as [number, number] };
  }, [logView, doc.goto, text]);
  // The text is in the editor (not a tree, table, preview, diff or page): the same cases as the views below.
  const inEditor = !(
    (mode === "tree" && parsed?.ok) ||
    ((mode === "diff" || mode === "rendered") && doc.root !== "project") ||
    (mode === "diff" && doc.path !== null) ||
    mode === "table" ||
    mode === "settings" ||
    (mode === "rendered" && doc.path !== null && disk === null) ||
    mode === "preview"
  );
  // Wrap (T-INV-61, DOC-04): per tab, by default on for Markdown, plain text and logs (D-197).
  const [wrapChoice, setWrapChoice] = useState(() => tabView(projectId, tabKey).wrap);
  const wrap = wrapChoice ?? wrapsByDefault(doc.title);
  const chooseWrap = (on: boolean) => {
    tabView(projectId, tabKey).wrap = on;
    setWrapChoice(on);
  };
  // How Tab and Enter indent (DOC-02; TASK-000103, DEC-000049): .editorconfig, else what the start of the file uses,
  // else the indentation setting (the project's own, else the global one), else the language's usual indentation.
  const tabWidth = useStore(editorPrefsStore, (s) => tabWidthOf(s, projectId));
  const indentChoice = useStore(editorPrefsStore, (s) => indentChoiceOf(s, projectId));
  // Scrolling past the last line in View and Edit (TASK-000097, `documents.scrollPastEnd`).
  const pastEnd = useStore(editorPrefsStore, (s) => s.scrollPastEnd);
  // The minimap in the Documents window's View and Edit (TASK-000096, `documents.minimap`); not in the main window's
  // panel.
  const minimapOn = useStore(editorPrefsStore, (s) => s.minimap);
  const inWindow = useContext(DocumentsPlace) === "window";
  const sample = text.length > INDENT_SAMPLE ? text.slice(0, INDENT_SAMPLE) : text;
  // The project's .editorconfig (T-INV-77): its indentation wins in Edit; Format applies its whitespace rules.
  const editorConfig = useEditorConfig(
    services.editorConfig,
    projectId,
    doc.kind === "file" ? doc.path : null,
    doc.root,
    doc.baseline ? `${doc.baseline.mtimeNs}:${doc.baseline.size}` : "",
  );
  const shownTabWidth = editorConfig?.tabWidth ?? tabWidth;
  const indentation = useMemo(() => {
    const [from, indentWith] = indentChoice.split(":") as [
      IndentSetting["from"],
      IndentSetting["indentWith"],
    ];
    return withEditorConfig(
      detectIndentation(sample, doc.title, languageOf(doc.title, sample), shownTabWidth, {
        indentWith,
        from,
      }),
      editorConfig,
      shownTabWidth,
    );
  }, [sample, doc.title, shownTabWidth, editorConfig, indentChoice]);
  const rules = editing && variant === "text" ? whitespaceRules(editorConfig) : null;
  const charset = editing ? charsetNote(editorConfig, text) : null;
  const editorCommands = useRef<EditorCommands | null>(null);
  /** Format (T-INV-77): the .editorconfig rules, read again now, applied in the editor as one undo step. */
  const format = async () => {
    const read = services.editorConfig;
    if (!read || doc.path === null) return;
    let config = editorConfig;
    try {
      config = await read(projectId, doc.path, doc.root);
    } catch {
      // The rules shown are used.
    }
    const changed = editorCommands.current?.transform((t) => applyEditorConfig(t, config));
    if (changed === false) services.notify(`${doc.title} already follows .editorconfig`);
  };
  // The CSV table's delimiter (T-INV-67, DOC-22): found in the file, or the one chosen for the tab.
  const tableText = disk ?? text;
  const sniffed = useMemo(
    () => (mode === "table" ? sniffDelimiter(tableText, doc.title) : ","),
    [mode, tableText, doc.title],
  );
  const [delimiterChoice, setDelimiterChoice] = useState(
    () => tabView(projectId, tabKey).csvDelimiter,
  );
  const delimiter = delimiterChoice ?? sniffed;
  const chooseDelimiter = (chosen: string) => {
    const next = chosen === sniffed ? undefined : chosen;
    tabView(projectId, tabKey).csvDelimiter = next;
    setDelimiterChoice(next);
  };

  return (
    <div className="documents__text">
      <div className="documents__bar">
        <ModeBar doc={doc} store={store} editable={fileEditable} decision={decision} />
        {/* One bar for the document's controls (DOC-13): modes, the JavaScript view, the editor's switches. */}
        {jsView && (
          <div className="documents__format" role="group" aria-label="JavaScript view">
            {wantFormatted && formatted.status === "pending" && (
              <span className="documents__format-note" role="status">
                Formatting…
              </span>
            )}
            {wantFormatted && formatted.status === "error" && (
              <span className="documents__format-note" role="status">
                Could not format{formatted.line !== null ? ` (line ${formatted.line})` : ""}:{" "}
                {formatted.message}. Showing the code as written.
              </span>
            )}
            <button type="button" aria-pressed={!asWritten} onClick={() => chooseAsWritten(false)}>
              Formatted
            </button>
            <button type="button" aria-pressed={asWritten} onClick={() => chooseAsWritten(true)}>
              As written
            </button>
          </div>
        )}
        {mode === "table" && (
          <div className="documents__options" role="group" aria-label="Table">
            <label>
              Separator{" "}
              <select value={delimiter} onChange={(e) => chooseDelimiter(e.currentTarget.value)}>
                {CSV_DELIMITERS.map((d) => (
                  <option key={d.delimiter} value={d.delimiter}>
                    {d.label}
                    {d.delimiter === sniffed ? " (found in the file)" : ""}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {inEditor && (
          <div className="documents__options" role="group" aria-label="Editor">
            {editing && (
              <span
                className="documents__indent"
                title={
                  indentation.editorConfig
                    ? `Indentation from ${editorConfig?.files.at(-1) ?? ".editorconfig"}: Tab and Enter indent with it`
                    : indentation.detected
                      ? "Indentation found in the file: Tab and Enter indent with it"
                      : indentation.setting === "project"
                        ? "The project's indentation (Settings › Project › Editor): Tab and Enter indent with it"
                        : indentation.setting === "global"
                          ? "The indentation setting (Settings › Global › Editor and documents): Tab and Enter indent with it"
                          : "The usual indentation for this file type: Tab and Enter indent with it"
                }
              >
                {indentationLabel(indentation)}
                {indentSourceLabel(indentation)}
              </span>
            )}
            {rules !== null && (
              <button
                type="button"
                title={`Apply .editorconfig to the text now: ${describeRules(rules)}. Saving applies it too. Undo with Ctrl+Z.`}
                onClick={() => void format()}
              >
                Format
              </button>
            )}
            <button
              type="button"
              aria-pressed={wrap}
              title="Wrap long lines at the panel's edge"
              onClick={() => chooseWrap(!wrap)}
            >
              Wrap
            </button>
          </div>
        )}
      </div>
      {lockedReadOnly && (
        <p className="documents__notice" role="note">
          {doc.title} is read-only on disk: Kodare will not change it unless you say so. Saving
          replaces it and keeps its permissions.
          <button
            type="button"
            className="documents__notice-action"
            onClick={() => {
              tabView(projectId, D.editorKey(doc)).editReadOnly = true;
              setEditAnyway(true);
            }}
          >
            Edit anyway
          </button>
        </p>
      )}
      {encoding !== undefined && (
        <p className="documents__notice" role="note">
          {encoding === "utf-8-invalid"
            ? `${doc.title} is not valid UTF-8: its invalid bytes are shown as �. `
            : `${doc.title} is encoded as ${ENCODING_NAMES[encoding]}, not UTF-8. `}
          It is shown read-only, since Kodare saves UTF-8 only.
        </p>
      )}
      {truncated !== undefined && (
        <p className="documents__notice" role="note">
          {doc.title} is {size(truncated)}: only its first 5 MB are shown (whole lines), read-only.{" "}
          {adviceText("pager", doc.title, true)}
          <LargeFileActions
            projectId={projectId}
            doc={doc}
            tool="pager"
            services={services}
            reveal
          />
        </p>
      )}
      {charset !== null && (
        <p className="documents__notice" role="note">
          {charset}
        </p>
      )}
      {decision !== undefined && (
        <ProtocolFileNote
          decision={decision}
          openDecision={(id) => store.getState().openView(D.decisionViewOf(id))}
        />
      )}
      {treeFailed && (
        <p className="documents__notice" role="status">
          {parsed === null
            ? `${doc.title} is too large for the tree (over 5 MB); showing the text.`
            : !parsed.ok &&
              `Could not read ${doc.title} as ${FORMAT_NAMES[treeFormatOf(doc.title) ?? "json"]}${
                parsed.line !== null ? ` (line ${parsed.line})` : ""
              }: ${parsed.message}. Showing the text.`}
          {parsed !== null && !parsed.ok && parsed.line !== null && editable && disk === null && (
            <button
              type="button"
              className="documents__notice-action"
              onClick={() =>
                actions.open(doc.path ?? doc.id, {
                  goto: { line: parsed.line! },
                  mode: "edit",
                  root: doc.root,
                })
              }
            >
              Edit at line {parsed.line}
            </button>
          )}
        </p>
      )}
      {mode === "tree" && parsed?.ok ? (
        <TreeView
          name={doc.title}
          tree={parsed.tree}
          source={treeText}
          state={doc.tree ?? defaultTreeState(parsed.tree.kind)}
          onState={(next) => actions.setTree(doc.id, next)}
          onOpenLine={(line) =>
            disk === null &&
            actions.open(doc.path ?? doc.id, { goto: { line }, mode: "edit", root: doc.root })
          }
          onCopy={(value, what) => {
            services.ipc
              .clipboardWrite("clipboard", value)
              .catch((e: unknown) =>
                services.notify(`Could not copy the ${what}: ${toIpcError(e).message}`),
              );
          }}
        />
      ) : (mode === "diff" || mode === "rendered") && doc.root !== "project" ? (
        <p className="documents__note">{NOT_IN_AIWS}</p>
      ) : mode === "diff" && doc.path !== null ? (
        <DiffView
          projectId={projectId}
          path={doc.path}
          version={
            doc.load.status === "loaded" && doc.load.content.kind === "text"
              ? `${doc.load.content.baseline.mtimeNs}:${doc.load.content.baseline.size}`
              : ""
          }
          dirty={D.isDirty(doc)}
          gitDiff={services.ipc.gitDiff}
          gitChanges={services.gitChanges}
          // A line of the diff opens the file there (T-INV-34): Edit where the file can be edited, else its text
          // mode (View).
          onOpenLine={(line) =>
            actions.open(doc.path!, {
              goto: { line },
              ...(editable ? { mode: "edit" as const } : {}),
              root: doc.root,
            })
          }
        />
      ) : mode === "settings" && disk === null ? (
        <SettingsFileView
          name={doc.title}
          text={text}
          editable={editable}
          dirty={D.isDirty(doc)}
          onChange={(next) => actions.edit(doc.id, next)}
          onSave={() => void actions.save(doc.id)}
          onReset={() =>
            actions.edit(
              doc.id,
              doc.load.status === "loaded" && doc.load.content.kind === "text"
                ? doc.load.content.text
                : text,
            )
          }
          onRestoreBackup={onRestoreBackup}
        />
      ) : mode === "table" ? (
        <CsvTable
          name={doc.title}
          text={tableText}
          delimiter={delimiter}
          scrollTop={doc.scrollTop}
          onScroll={(top) => actions.setScroll(doc.id, top)}
        />
      ) : mode === "rendered" && doc.path !== null && disk === null ? (
        <HtmlView
          projectId={projectId}
          tabKey={D.editorKey(doc)}
          path={doc.path}
          title={doc.title}
          version={diskVersions}
          dirty={D.isDirty(doc)}
          ipc={services.ipc}
          notify={services.notify}
          trusted={trusted}
        />
      ) : mode === "preview" && editable && disk === null && text.length <= PREVIEW_MAX_CHARS ? (
        <WysiwygPreview
          key={doc.id}
          projectId={projectId}
          title={doc.title}
          path={doc.path}
          text={text}
          onChange={(next) => actions.edit(doc.id, next)}
          readImage={(id, path) => services.ipc.fsReadImage(id, path, ...D.rootArg(doc.root))}
          openUrl={(url) => services.ipc.openUrl(url)}
          openDocument={(path, anchor) =>
            actions.open(path, { preview: true, root: doc.root, ...(anchor ? { anchor } : {}) })
          }
          anchor={doc.anchor ?? null}
          onAnchorDone={(found) => {
            actions.anchorDone(doc.id);
            if (!found) services.notify(`No heading "#${doc.anchor ?? ""}" in ${doc.title}`);
          }}
          notify={services.notify}
          scrollTop={doc.scrollTop}
          onScroll={(top) => actions.setScroll(doc.id, top)}
        />
      ) : mode === "preview" ? (
        <MarkdownPreview
          projectId={projectId}
          title={doc.title}
          path={doc.path}
          text={disk ?? text}
          readImage={(id, path) => services.ipc.fsReadImage(id, path, ...D.rootArg(doc.root))}
          openUrl={(url) => services.ipc.openUrl(url)}
          openDocument={(path, anchor) =>
            actions.open(path, { preview: true, root: doc.root, ...(anchor ? { anchor } : {}) })
          }
          anchor={doc.anchor ?? null}
          onAnchorDone={(found) => {
            actions.anchorDone(doc.id);
            if (!found) services.notify(`No heading "#${doc.anchor ?? ""}" in ${doc.title}`);
          }}
          notify={services.notify}
          scrollTop={doc.scrollTop}
          onScroll={(top) => actions.setScroll(doc.id, top)}
          onToggleTask={
            editable && disk === null
              ? (line) => {
                  const next = toggleTask(text, line);
                  if (next !== null) actions.edit(doc.id, next);
                }
              : undefined
          }
        />
      ) : (
        <CodeView
          key={variant}
          docId={variantKey(doc, variant)}
          cache={cache}
          name={doc.title}
          text={variant === "formatted" ? (formattedText ?? shown) : shown}
          editable={editing && own}
          lineNumbers={numbered}
          // The formatted lines are not the file's: it starts at the top and reports no position.
          scrollTop={
            variant === "formatted"
              ? (tabView(projectId, tabKey).formattedScroll ?? 0)
              : doc.scrollTop
          }
          goto={goto}
          focus={focusRequest === doc.id}
          onChange={own ? (next) => actions.edit(doc.id, next) : () => {}}
          onFlusher={own ? (flush) => actions.setFlusher(D.editorKey(doc), flush) : undefined}
          onScroll={(top) => {
            if (variant === "formatted") tabView(projectId, tabKey).formattedScroll = top;
            else actions.setScroll(doc.id, top);
          }}
          onGotoDone={() => actions.gotoDone(doc.id)}
          onFocusDone={() => actions.focusDone()}
          blame={variant === "text" ? blame : null}
          // A click on the blame (or Ctrl+Alt+B) opens its commit (T-INV-35, WA-08).
          onOpenCommit={(hash) => actions.openView(D.commitView(hash))}
          wrap={wrap}
          indentation={indentation}
          tabWidth={shownTabWidth}
          scrollPastEnd={pastEnd}
          minimap={minimapOn && inWindow && (mode === "edit" || mode === "view")}
          onEditor={
            variant === "text" ? (commands) => (editorCommands.current = commands) : undefined
          }
        />
      )}
    </div>
  );
}

/** What a file of the AI workspace outside the project does not offer yet: Git (diff), the page protocol (rendered
 * HTML, open in another application) cover the project root only (T-M5-02). */
const NOT_IN_AIWS = "Not available for files of the AI workspace outside the project.";

/** The bytes of an image or a PDF, one stable function per services object and root (the view reads again only when
 * the file changes). */
const byteReaders = new WeakMap<
  DocumentsServices,
  Map<RootKind, (id: string, path: string) => Promise<ArrayBuffer>>
>();
function readBytesOf(services: DocumentsServices, root: RootKind) {
  let byRoot = byteReaders.get(services);
  if (!byRoot) {
    byRoot = new Map();
    byteReaders.set(services, byRoot);
  }
  let read = byRoot.get(root);
  if (!read) {
    read = (id, path) => services.ipc.fsReadImage(id, path, ...D.rootArg(root));
    byRoot.set(root, read);
  }
  return read;
}
