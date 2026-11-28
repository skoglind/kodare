// One document's content by kind and mode. Text is shown in CodeMirror (CodeView.tsx), CSV also as a table
// (CsvTable.tsx), `.log` files in View without ANSI sequences; images are shown from their bytes through a `blob:` URL
// (CSP `img-src blob:`); binary and too large files get an explanation (REQ-DOC-09..11, -13).
import { JiraIssueView } from "./JiraIssueView";
import { PullRequestView } from "./PullRequestView";
import { DecisionView, type DecisionLinks } from "./decision/DecisionView";
import { DecisionHistory } from "./decision/DecisionHistory";
import { NO_DECISIONS } from "../../state/decisions";
import { SettingsView } from "../settings/SettingsView";
import { PdfView } from "./PdfView";
import { useFormatted } from "./format/useFormatted";
import { tabView, VIEW_VARIANTS, variantKey, type ViewVariant } from "./viewState";
import { HtmlView } from "./HtmlView";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { RootKind } from "../../ipc/types";
import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { isLog, stripAnsi, viewColumn } from "./ansi";
import { CodeView, type EditorCache } from "./CodeView";
import { CsvTable } from "./CsvTable";
import { lineText } from "./lines";
import { MarkdownPreview, PREVIEW_MAX_CHARS } from "./markdown/MarkdownPreview";
import { WysiwygPreview } from "./markdown/wysiwyg/WysiwygPreview";
import { toggleTask } from "./markdown/tasks";
import { defaultTreeState } from "./tree/model";
import { FORMAT_NAMES, parseStructured, treeFormatOf } from "./tree/parse";
import { TreeView } from "./tree/TreeView";
import { DiffView } from "./DiffView";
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
}

const MIB = 1024 * 1024;
const size = (bytes: number) =>
  bytes >= MIB ? `${(bytes / MIB).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

export function DocumentView(props: DocumentViewProps) {
  return (
    <div className="documents__view">
      <SyncBanner doc={props.doc} store={props.store} />
      <DocumentContent {...props} />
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
          <button type="button" onClick={() => void actions.save(doc.id)}>
            Save (recreate)
          </button>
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

function DocumentContent({ projectId, doc, store, services, cache }: DocumentViewProps) {
  const load = doc.load;
  // A PDF has no lines: a "go to line" that reached it is done (F-T-M4-14-10), once it is shown (F-M4-Q-03).
  const pdfGoto =
    !!doc.goto && load.status === "loaded" && load.content.kind === "image" && D.isPdf(doc.title);
  useEffect(() => {
    if (pdfGoto) store.getState().gotoDone(doc.id);
  }, [pdfGoto, store, doc.id]);
  const jiraKey = doc.kind === "view" ? D.jiraKeyOf(D.viewOf(doc)!) : null;
  if (jiraKey !== null)
    return <JiraIssueView projectId={projectId} issueKey={jiraKey} services={services.jira} />;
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
  if (doc.kind === "view" && D.viewOf(doc) === D.DECISION_HISTORY_VIEW)
    return (
      <DecisionHistory
        projectId={projectId}
        decisions={services.decisions ?? NO_DECISIONS}
        openDecision={(id) => store.getState().openView(D.decisionViewOf(id))}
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
      const note = (
        <p className="documents__note">
          {content.kind === "binary"
            ? `${doc.title} looks like a binary file (${size(content.size)}) and is not shown.`
            : `${doc.title} is too large to show (${size(content.size)}).`}
        </p>
      );
      // An SVG read as text keeps its modes, so Image stays reachable (F-T-M3-11-05).
      return D.isSvg(doc.title) ? (
        <div className="documents__text">
          <ModeBar doc={doc} store={store} editable={false} />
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
            readBytes={readPdf(services, doc.root)}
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
      return D.isSvg(doc.title) ? (
        <div className="documents__text">
          <ModeBar doc={doc} store={store} editable={false} />
          <ImageView
            projectId={projectId}
            doc={doc}
            mime={content.mime}
            version={content}
            services={services}
          />
        </div>
      ) : (
        <ImageView
          projectId={projectId}
          doc={doc}
          mime={content.mime}
          version={content}
          services={services}
        />
      );
    case "text":
      return (
        <TextView
          projectId={projectId}
          doc={doc}
          editable={content.editable}
          decision={content.decision}
          store={store}
          cache={cache}
          services={services}
        />
      );
  }
}

function ImageView({
  projectId,
  doc,
  mime,
  version,
  services,
}: {
  projectId: string;
  doc: D.Doc;
  mime: string;
  /** Changes when the file is read again. */
  version: unknown;
  services: DocumentsServices;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (doc.path === null) return;
    let created: string | null = null;
    let live = true;
    services.ipc.fsReadImage(projectId, doc.path, ...D.rootArg(doc.root)).then(
      (bytes) => {
        if (!live) return;
        created = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setUrl(created);
      },
      (e: unknown) => live && setError(toIpcError(e).message),
    );
    return () => {
      live = false;
      if (created) URL.revokeObjectURL(created);
    };
    // A new content object (reloaded from disk, T-M4-04) reads the image again.
  }, [projectId, doc.path, doc.root, mime, services, version]);
  if (error)
    return (
      <p className="documents__note" role="alert">
        Could not show the image: {error}
      </p>
    );
  return <div className="documents__image">{url && <img src={url} alt={doc.title} />}</div>;
}

/** The modes a document offers (D.modesOfName); the first is the default (D.defaultMode). */
export function modesOf(name: string): { mode: D.DocMode; label: string }[] {
  return D.modesOfName(name).map((mode) => ({ mode, label: MODE_LABELS[mode] ?? mode }));
}

const MODE_LABELS: Record<string, string> = {
  preview: "Preview",
  edit: "Edit",
  raw: "Raw",
  view: "View",
  table: "Table",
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
  const modes = modesOf(doc.title);
  const mode = modes.some((m) => m.mode === doc.mode) ? doc.mode : modes[0]!.mode;
  const dirty = D.isDirty(doc);
  const kind = doc.load.status === "loaded" ? doc.load.content.kind : null;
  // Why a mode is unavailable, from what was read (F-M3-Q-11).
  const reason = (m: D.DocMode) =>
    m === "edit" && !editable
      ? kind === "image"
        ? undefined
        : kind === "text"
          ? decision !== undefined
            ? "Decision files are read-only: answer in the decision view"
            : "Too large to edit (over 5 MB)"
          : kind === null
            ? "Loading…"
            : "Not editable: the file is not shown as text"
      : m === "image" && dirty
        ? "Save or discard the changes first"
        : undefined;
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

/** JavaScript files, formatted in View (REQ-DOC-22). */
export const isJs = (name: string): boolean => /\.(js|mjs|cjs|jsx)$/i.test(name);

function TextView({
  projectId,
  doc,
  editable,
  decision,
  store,
  cache,
  services,
}: {
  projectId: string;
  doc: D.Doc;
  editable: boolean;
  /** Set for a decision protocol file (its decision ID): read-only with a way to its decision view (T-M6-08). */
  decision?: string;
  store: DocumentsStoreApi;
  cache: EditorCache;
  services: DocumentsServices;
}) {
  const actions = store.getState();
  const modes = modesOf(doc.title);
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
  // Not editable because it is a decision file is still small enough for the tree.
  const small = editable || decision !== undefined;
  const parsed = useMemo(
    () => (chosen === "tree" && small ? parseStructured(doc.title, treeText) : null),
    [chosen, small, doc.title, treeText],
  );
  const treeFailed = chosen === "tree" && (parsed === null || !parsed.ok);
  const mode = treeFailed ? "view" : chosen;
  const editing = mode === "edit" && editable;
  // Line numbers in Edit and Raw only: View is for reading (user, 2026-11-26, D-060; was View too, AC-M3-44). A file
  // the tree cannot show keeps them, so the line its notice names can be found.
  const numbered = mode === "edit" || mode === "raw" || treeFailed;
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
  // Inline blame on the caret's line where the editor shows the file's own lines (Edit, Raw; D-097).
  const blame = useBlame({
    projectId,
    // Git covers the project only: no blame for a file of the AI workspace outside it (T-M5-02).
    path: doc.root === "project" ? doc.path : null,
    enabled: numbered && variant === "text" && doc.load.status === "loaded",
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

  return (
    <div className="documents__text">
      <ModeBar doc={doc} store={store} editable={editable} decision={decision} />
      {decision !== undefined && (
        <ProtocolFileNote
          decision={decision}
          openDecision={(id) => store.getState().openView(D.decisionViewOf(id))}
        />
      )}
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
          gitDiff={(id, path) => services.ipc.gitDiff(id, path)}
        />
      ) : mode === "table" ? (
        <CsvTable
          name={doc.title}
          text={disk ?? text}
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
          openDocument={(path) => actions.open(path, { preview: true, root: doc.root })}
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
          openDocument={(path) => actions.open(path, { preview: true, root: doc.root })}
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
        />
      )}
    </div>
  );
}

/** What a file of the AI workspace outside the project does not offer yet: Git (diff), the page protocol (rendered
 * HTML, open in another application) cover the project root only (T-M5-02). */
const NOT_IN_AIWS = "Not available for files of the AI workspace outside the project.";

/** The bytes of a PDF, one stable function per services object and root (the view reads again only when the file
 * changes). */
const pdfReaders = new WeakMap<
  DocumentsServices,
  Map<RootKind, (id: string, path: string) => Promise<ArrayBuffer>>
>();
function readPdf(services: DocumentsServices, root: RootKind) {
  let byRoot = pdfReaders.get(services);
  if (!byRoot) {
    byRoot = new Map();
    pdfReaders.set(services, byRoot);
  }
  let read = byRoot.get(root);
  if (!read) {
    read = (id, path) => services.ipc.fsReadImage(id, path, ...D.rootArg(root));
    byRoot.set(root, read);
  }
  return read;
}
