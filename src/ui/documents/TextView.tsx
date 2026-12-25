import { useCallback, useContext, useMemo } from "react";
import { useStore } from "zustand";
import { Button } from "../common/Button";
import { toIpcError } from "../../ipc/errors";
import type { TextEncoding } from "../../ipc/types";
import * as D from "../../state/documents";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import { charsetNote, whitespaceRules } from "../../state/whitespace";
import { isLog, stripAnsi, viewColumn } from "./ansi";
import { CodeView, type EditorCache } from "./CodeView";
import { CsvTable } from "./CsvTable";
import { sniffDelimiter } from "./csv";
import { DiffView } from "./DiffView";
import { showFile, showView, TakesFocus } from "./viewFocus";
import type { DocumentsServices } from "./DocumentsHost";
import { DocumentsPlace, wrapsByDefault } from "./editorPrefs";
import { HtmlView } from "./HtmlView";
import { LargeFileActions } from "./LargeFileAdvice";
import { lineText } from "./lines";
import { MarkdownPreview } from "./markdown/MarkdownPreview";
import { toggleTask } from "./markdown/tasks";
import { ModeBar, modesOf } from "./ModeBar";
import { ProtocolFileNote } from "./ProtocolFileNote";
import type { ItemLinks } from "../common/ItemLink";
import { SettingsFileView } from "./SettingsFileView";
import { TextBar } from "./TextBar";
import { defaultTreeState } from "./tree/model";
import { FORMAT_NAMES, parseStructured, treeFormatOf } from "./tree/parse";
import { TreeView } from "./tree/TreeView";
import { useBlame } from "./useBlame";
import { useIndentation } from "./useIndentation";
import { useTabPref } from "./useTabPref";
import { touchView } from "../../state/keptView";
import { tabView, VIEW_VARIANTS, variantKey, type ViewVariant } from "../../state/viewState";
import { fileSize } from "../../text/fileSize";
import { ENCODING_NAMES, MIB, NOT_IN_AIWS } from "./viewTexts";
import { useTrusted } from "../useTrusted";

/** The file's bytes, the same as the editable limit. */
const TREE_MAX_BYTES = 5 * MIB;

export function TextView({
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
  items,
  onRestoreBackup,
}: {
  projectId: string;
  doc: D.Doc;
  editable: boolean;
  readOnlyFile: boolean;
  /** A decision protocol file's ID: read-only. */
  decision?: string;
  /** Set when the file is not UTF-8: read-only. */
  encoding?: TextEncoding;
  /** Set when only the file's head is shown: the file's size. */
  truncated?: number;
  store: DocumentsStoreApi;
  cache: EditorCache;
  services: DocumentsServices;
  items?: ItemLinks;
  onRestoreBackup?: () => void;
}) {
  const actions = store.getState();
  const tabKey = D.editorKey(doc);
  const [editReadOnly, setEditReadOnly] = useTabPref(projectId, tabKey, "editReadOnly");
  const editAnyway = !!editReadOnly;
  const lockedReadOnly = fileEditable && readOnlyFile && !editAnyway;
  const editable = fileEditable && !lockedReadOnly;
  const modes = modesOf(doc);
  const chosen = modes.some((m) => m.mode === doc.mode) ? doc.mode : modes[0]!.mode;
  const focusRequest = useStore(store, (s) => s.focusRequest);
  const trusted = useTrusted(services.trust, projectId);
  const text = D.currentText(doc);
  // A log's View has no ANSI sequences and never hands text back; its lines are the file's lines,
  // only a hit's columns are mapped. A file the tree cannot show falls back to text.
  const small =
    editable ||
    decision !== undefined ||
    (encoding !== undefined &&
      doc.load.status === "loaded" &&
      doc.load.content.kind === "text" &&
      doc.load.content.baseline.size <= TREE_MAX_BYTES);
  const parsed = useMemo(
    () => (chosen === "tree" && small ? parseStructured(doc.title, text) : null),
    [chosen, small, doc.title, text],
  );
  const treeFailed = chosen === "tree" && (parsed === null || !parsed.ok);
  const mode = treeFailed ? "view" : chosen;
  const editing = mode === "edit" && editable;
  const logView = isLog(doc.title) && mode === "view";
  const shown = useMemo(() => (logView ? stripAnsi(text) : text), [logView, text]);
  const variant: ViewVariant = logView ? "log" : "text";
  const own = VIEW_VARIANTS[variant].own;
  const numbered = mode === "edit" || mode === "view";
  // The blame is of the file's own lines; a file the tree cannot show keeps it.
  const blamed = mode === "edit" || treeFailed;
  const blame = useBlame({
    projectId,
    // Git covers the project only.
    path: doc.root === "project" ? doc.path : null,
    enabled: blamed && variant === "text" && doc.load.status === "loaded",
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
  // The same cases as the views below.
  const inEditor = !(
    (mode === "tree" && parsed?.ok) ||
    ((mode === "diff" || mode === "rendered") && doc.root !== "project") ||
    (mode === "diff" && doc.path !== null) ||
    mode === "table" ||
    mode === "settings" ||
    (mode === "rendered" && doc.path !== null) ||
    mode === "preview"
  );
  const [wrapChoice, chooseWrap] = useTabPref(projectId, tabKey, "wrap");
  const wrap = wrapChoice ?? wrapsByDefault(doc.title);
  // The minimap is the Documents window's only.
  const inWindow = useContext(DocumentsPlace) === "window";
  const { indentation, editorConfig, shownTabWidth, editorCommands, format } = useIndentation(
    projectId,
    doc,
    text,
    services,
  );
  const rules = editing && variant === "text" ? whitespaceRules(editorConfig) : null;
  const charset = editing ? charsetNote(editorConfig, text) : null;
  const sniffed = useMemo(
    () => (mode === "table" ? sniffDelimiter(text, doc.title) : ","),
    [mode, text, doc.title],
  );
  const [delimiterChoice, setDelimiterChoice] = useTabPref(projectId, tabKey, "csvDelimiter");
  const delimiter = delimiterChoice ?? sniffed;
  // Only for the tab's first editor: a later one starts where the user is now.
  const savedPlace = cache.has(variantKey(doc, "text"))
    ? undefined
    : tabView(projectId, tabKey).place;
  const onPlace = useCallback(() => touchView(projectId), [projectId]);
  const chooseDelimiter = (chosen: string) =>
    setDelimiterChoice(chosen === sniffed ? undefined : chosen);

  return (
    <div className="documents__text">
      {!inEditor && !(mode === "diff" && doc.root === "project") && <TakesFocus />}
      <div className="documents__modebar">
        <ModeBar doc={doc} store={store} editable={fileEditable} decision={decision} />
        <TextBar
          mode={mode}
          inEditor={inEditor}
          editing={editing}
          indentation={indentation}
          rules={rules}
          wrap={wrap}
          onWrap={chooseWrap}
          onFormat={() => void format()}
          delimiter={delimiter}
          sniffed={sniffed}
          onDelimiter={chooseDelimiter}
        />
      </div>
      {lockedReadOnly && (
        <p className="documents__notice" role="note">
          Read-only on disk. Saving replaces it anyway.
          <Button className="documents__notice-action" onClick={() => setEditReadOnly(true)}>
            Edit anyway
          </Button>
        </p>
      )}
      {encoding !== undefined && (
        <p className="documents__notice" role="note">
          Read-only: {ENCODING_NAMES[encoding]}
          {encoding === "utf-8-invalid" && ", shown as �"}
        </p>
      )}
      {truncated !== undefined && (
        <p className="documents__notice" role="note">
          Read-only: the first 5 MB of {fileSize(truncated)}
          <LargeFileActions projectId={projectId} doc={doc} tool="pager" services={services} />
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
          openDecision={(id) => showView(store, D.decisionViewOf(id))}
        />
      )}
      {treeFailed && (
        <p className="documents__notice" role="status">
          {parsed === null
            ? "Too large for the tree (over 5 MB)"
            : !parsed.ok &&
              `Could not read it as ${FORMAT_NAMES[treeFormatOf(doc.title) ?? "json"]}${
                parsed.line !== null ? ` (line ${parsed.line})` : ""
              }: ${parsed.message}`}
          {parsed !== null && !parsed.ok && parsed.line !== null && editable && (
            <Button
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
            </Button>
          )}
        </p>
      )}
      {mode === "tree" && parsed?.ok ? (
        <TreeView
          name={doc.title}
          tree={parsed.tree}
          source={text}
          state={doc.tree ?? defaultTreeState()}
          onState={(next) => actions.setTree(doc.id, next)}
          onOpenLine={(line) =>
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
          tabKey={tabKey}
          path={doc.path}
          version={
            doc.load.status === "loaded" && doc.load.content.kind === "text"
              ? `${doc.load.content.baseline.mtimeNs}:${doc.load.content.baseline.size}`
              : ""
          }
          dirty={D.isDirty(doc)}
          gitDiff={services.ipc.gitDiff}
          gitChanges={services.gitChanges}
          // Edit where the file can be edited, else its text mode.
          onOpenLine={(line) =>
            actions.open(doc.path!, {
              goto: { line },
              ...(editable ? { mode: "edit" as const } : {}),
              root: doc.root,
            })
          }
          copy={(text) => services.ipc.clipboardWrite("clipboard", text)}
          notify={services.notify}
          comment={services.commentDiff}
        />
      ) : mode === "settings" ? (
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
          text={text}
          delimiter={delimiter}
          scrollTop={doc.scrollTop}
          onScroll={(top) => actions.setScroll(doc.id, top)}
        />
      ) : mode === "rendered" && doc.path !== null ? (
        <RenderedHtml
          store={store}
          projectId={projectId}
          tabKey={tabKey}
          path={doc.path}
          title={doc.title}
          dirty={D.isDirty(doc)}
          services={services}
          trusted={trusted}
        />
      ) : mode === "preview" ? (
        <MarkdownPreview
          projectId={projectId}
          title={doc.title}
          path={doc.path}
          text={text}
          readImage={(id, path) => services.ipc.fsReadImage(id, path, doc.root)}
          openUrl={(url) => services.ipc.openUrl(url)}
          openDocument={(path, anchor) =>
            showFile(store, path, {
              preview: true,
              root: doc.root,
              ...(anchor ? { anchor } : {}),
            })
          }
          anchor={doc.anchor ?? null}
          onAnchorDone={(found) => {
            actions.anchorDone(doc.id);
            if (!found) services.notify(`No heading "#${doc.anchor ?? ""}" in ${doc.title}`);
          }}
          notify={services.notify}
          items={items}
          scrollTop={doc.scrollTop}
          onScroll={(top) => actions.setScroll(doc.id, top)}
          onToggleTask={
            editable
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
          {...(own ? { place: savedPlace, onPlace } : {})}
          name={doc.title}
          text={shown}
          editable={editing && own}
          lineNumbers={numbered}
          scrollTop={doc.scrollTop}
          goto={goto}
          focus={focusRequest === doc.id}
          onChange={own ? (next) => actions.edit(doc.id, next) : () => {}}
          onFlusher={own ? (flush) => actions.setFlusher(D.editorKey(doc), flush) : undefined}
          onScroll={(top) => actions.setScroll(doc.id, top)}
          onGotoDone={() => actions.gotoDone(doc.id)}
          onFocusDone={() => actions.focusDone()}
          blame={variant === "text" ? blame : null}
          onOpenCommit={(hash) => showView(store, D.commitView(hash))}
          wrap={wrap}
          indentation={indentation}
          tabWidth={shownTabWidth}
          minimap={inWindow && (mode === "edit" || mode === "view")}
          onEditor={
            variant === "text" ? (commands) => (editorCommands.current = commands) : undefined
          }
        />
      )}
    </div>
  );
}

/** Only this view follows the store for the files its page uses; others: its Reload button. */
function RenderedHtml({
  store,
  projectId,
  tabKey,
  path,
  title,
  dirty,
  services,
  trusted,
}: {
  store: DocumentsStoreApi;
  projectId: string;
  tabKey: string;
  path: string;
  title: string;
  dirty: boolean;
  services: DocumentsServices;
  trusted: boolean;
}) {
  const diskVersions = useStore(store, (s) =>
    s.docs
      // Only what a page loads.
      .filter((d) => /\.(html?|css|m?js|svg)$/i.test(d.title))
      .map(
        (d) =>
          `${d.id}=${
            d.load.status === "loaded" && d.load.content.kind === "text"
              ? `${d.load.content.baseline.mtimeNs}:${d.load.content.baseline.size}`
              : ""
          }`,
      )
      // One line per document, its id first: `pageChanged` can tell which file changed.
      .join("\n"),
  );
  return (
    <HtmlView
      projectId={projectId}
      tabKey={tabKey}
      path={path}
      title={title}
      version={diskVersions}
      dirty={dirty}
      ipc={services.ipc}
      notify={services.notify}
      trusted={trusted}
    />
  );
}
