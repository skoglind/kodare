import { Button } from "../common/Button";
import { JiraIssueView } from "../../features/jira";
import { PullRequestView } from "../../features/github";
import { DecisionView, type DecisionLinks, DecisionHistory } from "../../features/decisions";
import { NO_DECISIONS } from "../../state/decisions";
import { NO_TASKS, TaskView } from "../../features/tasks";
import { SettingsView } from "../settings/SettingsView";
import { UsageRulesView } from "../../features/claude";
import { PdfView } from "./PdfView";
import { ModeBar } from "./ModeBar";
import { TextView } from "./TextView";
import { fileSize } from "../../text/fileSize";
import { NOT_IN_AIWS } from "./viewTexts";
import { LargeFileActions, toolFor } from "./LargeFileAdvice";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { touchView } from "../../state/keptView";
import { tabView } from "../../state/viewState";
import { openedFrom } from "../rowFocus";
import { followScroll } from "../useKept";
import { toIpcError } from "../../ipc/errors";
import type { RootKind } from "../../ipc/types";
import * as D from "../../state/documents";
import { parseView, VIEW_KINDS } from "../../state/viewKinds";
import type { DocumentsStoreApi } from "../../state/documentsStore";
import { ConfirmCard } from "../common/DialogCard";
import type { ItemLinks } from "../common/ItemLink";
import { ImageView } from "./ImageView";
import { itemLinks } from "./itemLinks";
import { DiffView } from "./DiffView";
import { showFile, showView, TakesFocus, ViewFocusFrame, viewScroller } from "./viewFocus";
import { ChangesView, CommitView, HistoryView } from "../../features/git";
import { PictureReview } from "../../features/pictures";
import { PICTURES_DIR } from "../../state/paths";
import { CompareView } from "./CompareView";
import type { EditorCache } from "./CodeView";
import type { DocumentsServices } from "./DocumentsHost";
import { useTrusted } from "../useTrusted";
import { ErrorLine, Loading } from "../common/loadStates";

interface DocumentViewProps {
  projectId: string;
  cache: EditorCache;
  doc: D.Doc;
  store: DocumentsStoreApi;
  services: DocumentsServices;
  onRestoreBackup?: () => void;
}

export function DocumentView(props: DocumentViewProps) {
  const { doc, store, projectId } = props;
  const texts = doc.compare ? D.compareTexts(doc) : null;
  const editable =
    doc.load.status === "loaded" && doc.load.content.kind === "text" && doc.load.content.editable;
  const root = useRef<HTMLDivElement>(null);
  const view = doc.kind === "view" ? parseView(D.viewOf(doc)) : null;
  const inPixels = (view !== null && !VIEW_KINDS[view.kind].remote) || doc.mode === "diff";
  const tabKey = D.editorKey(doc);
  useLayoutEffect(() => {
    if (!inPixels || !root.current) return;
    const tab = tabView(projectId, tabKey);
    return followScroll(
      root.current,
      tab.scroll ?? 0,
      (top) => {
        tab.scroll = top;
        touchView(projectId);
      },
      () => viewScroller(root.current),
    );
  }, [projectId, tabKey, inPixels]);
  return (
    <ViewFocusFrame store={store} docId={doc.id} root={root}>
      <SaveErrorBanner doc={doc} store={store} />
      <SyncBanner doc={doc} store={store} />
      {texts ? (
        <>
          <TakesFocus />
          <CompareView
            title={doc.title}
            disk={texts.disk}
            mine={texts.mine}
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
        </>
      ) : (
        <>
          {!waits(doc) && <TakesFocus />}
          <DocumentContent {...props} />
        </>
      )}
    </ViewFocusFrame>
  );
}

/** Its content takes the focus itself, once it has been read (`useViewFocus`, the editor). */
function waits(doc: D.Doc): boolean {
  if (doc.kind !== "view")
    return (
      doc.load.status === "loading" ||
      (doc.load.status === "loaded" && doc.load.content.kind === "text")
    );
  const kind = parseView(D.viewOf(doc))?.kind;
  return kind !== "settings" && kind !== "usage-rules" && kind !== "decision-history";
}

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
        <Button onClick={() => actions.requestSaveAs(doc.id)}>Save as…</Button>
      )}
      <Button onClick={() => actions.dismissSaveError(doc.id)}>Dismiss</Button>
    </div>
  );
}

function SyncBanner({ doc, store }: { doc: D.Doc; store: DocumentsStoreApi }) {
  const [confirm, setConfirm] = useState<"overwrite" | "discard" | null>(null);
  const titleId = useId();
  // Focus goes back to the button that asked.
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
        {/* Only editable text can be written back. */}
        {D.isEditableText(doc) && (
          <>
            <Button onClick={() => void actions.save(doc.id)}>Save (recreate)</Button>
            {/* Its folder may be gone too: Save (recreate) then fails. */}
            <Button onClick={() => actions.requestSaveAs(doc.id)}>Save as…</Button>
          </>
        )}
        {/* The banner is the question for the text it still holds; edits on top are still asked
           about. */}
        <Button
          onClick={() =>
            D.isDirty(doc) ? void actions.requestClose([doc.id]) : actions.closeAnswered(doc.id)
          }
        >
          Close
        </Button>
      </div>
    );
  }
  const diskIsText = sync.disk.kind === "text";
  return (
    <>
      <div className="documents__sync documents__sync--warning" role="alert">
        <span>
          {doc.title} changed on disk, and you have unsaved changes.
          {!diskIsText && " The file on disk is no longer text."}
        </span>
        {diskIsText && (
          <Button
            aria-pressed={!!doc.compare}
            onClick={() => actions.compare(doc.id, !doc.compare)}
          >
            Compare
          </Button>
        )}
        <Button onClick={(e) => ask("overwrite", e.currentTarget)}>Overwrite disk…</Button>
        <Button onClick={(e) => ask("discard", e.currentTarget)}>Discard mine…</Button>
        {D.isEditableText(doc) && (
          <Button onClick={() => actions.requestSaveAs(doc.id)}>Save mine as…</Button>
        )}
      </div>
      {/* Outside the alert, so opening it does not announce the banner again. */}
      {confirm && (
        <ConfirmCard
          modal
          tone="danger"
          titleId={titleId}
          title={
            confirm === "overwrite"
              ? `Overwrite ${doc.title} on disk? The changes there are lost.`
              : `Discard your changes to ${doc.title}?`
          }
          confirm={confirm === "overwrite" ? "Overwrite" : "Discard mine"}
          onConfirm={() => {
            const which = confirm;
            setConfirm(null);
            if (which === "overwrite") void actions.overwriteDisk(doc.id);
            else actions.discardMine(doc.id);
          }}
          onCancel={answered}
        />
      )}
    </>
  );
}

/** The backend's path guard checks the paths. */
function decisionLinks(
  store: DocumentsStoreApi,
  services: DocumentsServices,
  items: ItemLinks,
): DecisionLinks {
  return {
    items,
    openFile: (path, line) =>
      showFile(store, path, line !== null ? { goto: { line } } : { preview: true }),
    openDecision: (id) => showView(store, D.decisionViewOf(id)),
    elsewhere: services.elsewhere,
    openHistory: () => showView(store, D.DECISION_HISTORY_VIEW),
    openUrl: (url) => services.ipc.openUrl(url),
    notify: services.notify,
    copy: (text) => services.ipc.clipboardWrite("clipboard", text),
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
  const trusted = useTrusted(services.trust, projectId);
  // A PDF has no lines: a "go to line" that reached it is done once it is shown.
  const pdfGoto =
    !!doc.goto && load.status === "loaded" && load.content.kind === "image" && D.isPdf(doc.title);
  useEffect(() => {
    if (pdfGoto) store.getState().gotoDone(doc.id);
  }, [pdfGoto, store, doc.id]);
  const { tasks = NO_TASKS, decisions = NO_DECISIONS } = services;
  const items = useMemo(
    () => itemLinks(projectId, store, { tasks, decisions }),
    [projectId, store, tasks, decisions],
  );
  const view = doc.kind === "view" ? parseView(D.viewOf(doc)) : null;
  if (view?.kind === "jira")
    return (
      <JiraIssueView
        projectId={projectId}
        issueKey={view.key}
        trusted={trusted}
        services={services.jira}
        openIssue={(key) => showView(store, `jira:${key}`)}
      />
    );
  if (view?.kind === "github")
    return (
      <PullRequestView
        projectId={projectId}
        repo={view.repo}
        number={view.number}
        trusted={trusted}
        services={services.github}
        openFile={(path, line) =>
          showFile(store, path, line !== null ? { goto: { line } } : { mode: "edit" })
        }
        openCommit={(hash) => showView(store, D.commitView(hash))}
      />
    );
  if (view?.kind === "decision")
    return (
      <DecisionView
        projectId={projectId}
        decisionId={view.id}
        decisions={services.decisions ?? NO_DECISIONS}
        links={decisionLinks(store, services, items)}
        answering={services.decisionAnswering}
      />
    );
  if (view?.kind === "task")
    return (
      <TaskView
        projectId={projectId}
        taskId={view.id}
        tasks={services.tasks ?? NO_TASKS}
        links={{
          openUrl: (url) => services.ipc.openUrl(url),
          notify: services.notify,
          copy: services.copy,
          items,
          giveLine: services.giveLine,
          openTask: (id) => showView(store, D.taskViewOf(id)),
        }}
      />
    );
  if (view?.kind === "decision-history")
    return (
      <DecisionHistory
        projectId={projectId}
        decisions={services.decisions ?? NO_DECISIONS}
        menu={{ openInbox: services.openInbox, copy: services.copy, notify: services.notify }}
        openDecision={(id, keep) => {
          openedFrom("decision", projectId, id, () => {
            const list = D.viewTabId(D.DECISION_HISTORY_VIEW);
            if (!store.getState().docs.some((d) => d.id === list)) return false;
            showView(store, D.DECISION_HISTORY_VIEW);
            return true;
          });
          showView(store, D.decisionViewOf(id), keep);
        }}
      />
    );
  if (view?.kind === "usage-rules" && services.settingsView)
    return <UsageRulesView services={services.settingsView} projectId={projectId} />;
  if (view?.kind === "gitdiff")
    return (
      <div className="documents__text">
        <DiffView
          projectId={projectId}
          tabKey={D.editorKey(doc)}
          path={view.path}
          version=""
          dirty={false}
          gitDiff={services.ipc.gitDiff}
          gitChanges={services.gitChanges}
          copy={(text) => services.ipc.clipboardWrite("clipboard", text)}
          notify={services.notify}
          comment={services.commentDiff}
        />
      </div>
    );
  if (view?.kind === "git-changes")
    return (
      <ChangesView
        projectId={projectId}
        tabKey={D.editorKey(doc)}
        source={services.gitChangedFiles?.(projectId) ?? null}
        services={{
          gitDiff: services.ipc.gitDiff,
          copy: (text) => services.ipc.clipboardWrite("clipboard", text),
          notify: services.notify,
          comment: services.commentDiff,
        }}
        openFile={(path, line) =>
          showFile(store, path, line !== null ? { goto: { line } } : { preview: true })
        }
        openHistory={(path) => showView(store, D.gitHistoryView(path))}
      />
    );
  if (view?.kind === "commit")
    return (
      <CommitView
        projectId={projectId}
        hash={view.hash}
        services={{
          gitCommit: services.ipc.gitCommit,
          gitCommitDiff: services.ipc.gitCommitDiff,
          copy: (text) => services.ipc.clipboardWrite("clipboard", text),
          openUrl: services.ipc.openUrl,
          notify: services.notify,
          gitChanges: services.gitChanges,
          comment: services.commentDiff,
        }}
        openFile={(path, line) =>
          showFile(store, path, line !== null ? { goto: { line } } : { preview: true })
        }
        openCommit={(hash) => showView(store, D.commitView(hash))}
        openHistory={(path) => showView(store, D.gitHistoryView(path))}
      />
    );
  if (view?.kind === "githistory")
    return (
      <HistoryView
        projectId={projectId}
        path={view.path}
        services={{
          gitHistory: services.ipc.gitHistory,
          gitChanges: services.gitChanges,
          copy: (text) => services.ipc.clipboardWrite("clipboard", text),
          notify: services.notify,
        }}
        openCommit={(hash, keep) => showView(store, D.commitView(hash), keep)}
      />
    );
  if (doc.kind === "view")
    return services.settingsView ? (
      <SettingsView services={services.settingsView} projectId={projectId} />
    ) : (
      <p className="documents__note">Settings are not available here</p>
    );
  if (load.status === "loading") return <Loading className="documents__note" />;
  if (load.status === "error") {
    return (
      <ErrorLine className="documents__note">
        Could not open {doc.title}: {load.message}
      </ErrorLine>
    );
  }
  const content = load.content;
  switch (content.kind) {
    case "binary":
    case "tooLarge": {
      const path = doc.path;
      const reveal = () =>
        path !== null &&
        void services.ipc
          .revealInFileManager(projectId, path, doc.root)
          .catch((e: unknown) =>
            services.notify(`Could not show ${doc.title}: ${toIpcError(e).message}`),
          );
      const note = (
        <div className="documents__unshown">
          <p className="documents__note">
            {content.kind === "binary"
              ? `Binary file (${fileSize(content.size)}), not shown`
              : `Too large to show (${fileSize(content.size)})`}
          </p>
          {path !== null && (
            <p className="documents__note-actions">
              {content.kind === "tooLarge" ? (
                <LargeFileActions
                  projectId={projectId}
                  doc={doc}
                  tool={toolFor(doc.title)}
                  services={services}
                />
              ) : (
                <Button className="documents__notice-action" onClick={reveal}>
                  Show in file manager
                </Button>
              )}
            </p>
          )}
        </div>
      );
      // An SVG read as text keeps its modes, so Image stays reachable.
      return D.isSvg(doc.title) ? (
        <div className="documents__text">
          <div className="documents__modebar">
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
              // The page commands serve the project root only.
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
          fileSize={fileSize(content.size)}
          version={content}
          readBytes={readBytesOf(services, doc.root)}
          modes={
            D.isSvg(doc.title) ? <ModeBar doc={doc} store={store} editable={false} /> : undefined
          }
          review={
            services.pictureReviews &&
            doc.root === "project" &&
            doc.path.slice(0, doc.path.lastIndexOf("/")) === PICTURES_DIR && (
              <PictureReview
                projectId={projectId}
                path={doc.path}
                reviews={services.pictureReviews}
                onTrashed={() => store.getState().closeAnswered(doc.id)}
              />
            )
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
          items={items}
          onRestoreBackup={onRestoreBackup}
        />
      );
  }
}

/**
 * One stable function per services object and root: the view reads again only when the file
 * changes.
 */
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
    read = (id, path) => services.ipc.fsReadImage(id, path, root);
    byRoot.set(root, read);
  }
  return read;
}
