// The rendered HTML view (REQ-DOC-20, AC-M4-18, T-M4-12, D-058): the page as a browser shows it, in a frame that
// cannot reach Kodare. The frame is sandboxed with scripts allowed but without same-origin, top navigation, popups
// or forms, so the page has an opaque origin: no Tauri IPC (Kodare's scripts are injected in the main frame only),
// no storage of Kodare's, no way to move the Kodare window. Its file and the files it references come from the
// project-scoped `kodare-page:` protocol (src-tauri/src/page.rs), read-only and behind the path guard. A clicked
// link arrives as a message from the frame and, once the user confirms it in Kodare's own question ("Open <url> in your
// browser?", RV-08), opens in the system browser (http, https, mailto).
//
// A page never runs on open (J1, D-131; earlier only restored tabs waited, F-M4-S-02): every opening — a preview
// tab, a restored tab, Quick open, a link — shows a "Run page" gate, and the frame exists only after that click.
// The click holds for the tab (`TabView.pageRun`) until it is closed or a file the page loads (it, or an open
// stylesheet or script) changes on disk: a new version waits for a new click (RV-07). Opening the file again asks
// again. The page's CSP (page.rs) allows no network and no `eval`.
//
// In a project the user trusts (D-135, T-TRUST-01) the gate and the link question are not shown: the page runs on
// open (and again after a change on disk) and a link the page hands over opens in the browser at once. The frame, its
// sandbox and the page's CSP are the same in both states. Revoking the trust brings the gate back at once, also for a
// page that is running (the host also forgets the tabs' Run page clicks, `resetPageRuns`).
import { useEffect, useRef, useState } from "react";
import type { Ipc } from "../../ipc/commands";
import { toIpcError } from "../../ipc/errors";
import { DialogButton, DialogCard } from "../common/DialogCard";
import { IS_WINDOWS } from "../platform";
import { tabView, viewsOf } from "./viewState";

/**
 * The address of a project file in the page protocol: each wire-path component percent-encoded. Under WebView2
 * (Windows) the protocol is served as `http://kodare-page.localhost` (page.rs `ORIGIN`, TASK-000132).
 */
export const pageUrl = (
  token: string,
  path: string,
  version: string,
  windows: boolean = IS_WINDOWS,
): string =>
  `${windows ? "http://kodare-page.localhost" : "kodare-page://localhost"}/${token}/${path.split("/").map(encodeURIComponent).join("/")}?v=${encodeURIComponent(version)}`;

/** A short stand-in for a long version string (FNV-1a, hex). */
export function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

/** The frame's sandbox: scripts only (no same-origin, top navigation, popups, forms, downloads). */
export const SANDBOX = "allow-scripts";

/** Links a page may hand to the system browser. */
const OPENABLE = /^(https?:|mailto:)/i;

/** The versions in HtmlView's `version`: one `<document id>=<mtime:size>` line per open document ("" while loading). */
function versionsOf(version: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of version.split("\n")) {
    const at = line.lastIndexOf("=");
    if (at >= 0) map.set(line.slice(0, at), line.slice(at + 1));
  }
  return map;
}

/**
 * Whether a file the page ran with has changed on disk since (RV-07): a document known then and now with another
 * version. Documents opened or closed since, or still loading, change nothing.
 */
export function pageChanged(ranWith: string, version: string): boolean {
  const now = versionsOf(version);
  for (const [id, was] of versionsOf(ranWith)) {
    const is = now.get(id);
    if (was !== "" && is !== undefined && is !== "" && is !== was) return true;
  }
  return false;
}

/**
 * `ranWith` with the versions of documents that were still loading then and are known now: a file that loaded after
 * Run page is compared from that first version on (it is what the page loaded).
 */
export function pageKnown(ranWith: string, version: string): string {
  const now = versionsOf(version);
  return [...versionsOf(ranWith)]
    .map(([id, was]) => `${id}=${was === "" ? (now.get(id) ?? "") : was}`)
    .join("\n");
}

export function HtmlView({
  projectId,
  tabKey,
  path,
  title,
  version,
  dirty,
  ipc,
  notify,
  trusted = false,
}: {
  projectId: string;
  /** The tab's editor key: "Run page" holds for this tab only. */
  tabKey: string;
  path: string;
  title: string;
  /** Changes when the file on disk changed (saved here, or by someone else): the page is loaded again. */
  version: string;
  /** Unsaved changes are not shown: the page is the file on disk. */
  dirty: boolean;
  ipc: Pick<Ipc, "pageToken" | "pageOpenExternal" | "openUrl">;
  notify(text: string): void;
  /** The user trusts the project (D-135): no gate, no link question. False while unknown. */
  trusted?: boolean;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  // The run state lives in the tab's view state (it outlives this component while the tab is open); `ran` only
  // renders again after Run page.
  const [, setRan] = useState(0);
  const view = tabView(projectId, tabKey);
  // The trust revoked while this view is shown: the page goes back behind the gate (D-135).
  const wasTrusted = useRef(trusted);
  const revoked = wasTrusted.current && !trusted;
  wasTrusted.current = trusted;
  if (revoked) {
    view.pageRun = undefined;
    view.pageChanged = false;
  }
  if (view.pageRun !== undefined && pageChanged(view.pageRun, version)) {
    // A new version of a file the page loads: it does not run again without a new click (RV-07). Sticky until then,
    // also when the changed file is closed afterwards.
    view.pageRun = undefined;
    view.pageChanged = true;
  } else if (view.pageRun !== undefined) view.pageRun = pageKnown(view.pageRun, version);
  const running = trusted || view.pageRun !== undefined;
  const trustedRef = useRef(trusted);
  trustedRef.current = trusted;
  const run = () => {
    view.pageRun = version;
    view.pageChanged = false;
    askedRef.current = null;
    setAsked(null);
    setRan((n) => n + 1);
  };
  // A link the page asked to open, waiting for the user's answer in Kodare's bar (RV-08).
  const [asked, setAsked] = useState<string | null>(null);
  const askedRef = useRef<string | null>(null);
  const answer = (open: boolean) => {
    const url = askedRef.current;
    askedRef.current = null;
    setAsked(null);
    if (open && url) openLink.current(url);
  };
  // Opens a link in the system browser (the latest `ipc` and `notify`, also from the message listener).
  const openLink = useRef<(url: string) => void>(() => undefined);
  openLink.current = (url: string) => {
    ipc
      .openUrl(url)
      .catch((err: unknown) => notify(`Could not open the link: ${toIpcError(err).message}`));
  };
  // A view reused for another tab (React keeps the component when only the props change): another page's question
  // is not this one's.
  const [shownKey, setShownKey] = useState(tabKey);
  if (revoked && asked !== null) {
    askedRef.current = null;
    setAsked(null);
  }
  if (shownKey !== tabKey) {
    setShownKey(tabKey);
    askedRef.current = null;
    setAsked(null);
  }

  useEffect(() => {
    let live = true;
    const views = viewsOf(projectId);
    let pending = views.pageToken;
    if (!pending) {
      const asked = ipc.pageToken(projectId);
      pending = views.pageToken = asked;
      // A failed request is asked again next time.
      asked.catch(() => {
        if (views.pageToken === asked) views.pageToken = null;
      });
    }
    pending.then(
      (t) => live && setToken(t),
      (e: unknown) => live && setFailed(toIpcError(e).message),
    );
    return () => {
      live = false;
    };
  }, [ipc, projectId]);

  // Links clicked in the page (the backend's link script posts them).
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const data = e.data as { kodarePage?: unknown; url?: unknown } | null;
      if (data?.kodarePage !== "open" || typeof data.url !== "string") return;
      if (!OPENABLE.test(data.url)) return;
      // Only after the user clicked into the page (it has the focus), so a page cannot even ask by itself
      // (F-T-M4-12-05).
      if (document.activeElement !== frame.current) return;
      // A trusted project's page opens its links without a question (D-135); the scheme is checked above and again
      // in the backend.
      if (trustedRef.current) {
        openLink.current(data.url);
        return;
      }
      // Every open is confirmed in Kodare's own bar (RV-08). Kodare cannot see clicks inside the frame (its pointer
      // events stay in the page's document, and the page's script could fake any it reports), so "a click just
      // before" cannot be checked; one focus click let the page open links at will. A question with the URL in
      // full, answered outside the frame, is the simple safe rule. While one is asked, the page cannot swap its URL
      // or ask again: further requests are dropped.
      if (askedRef.current !== null) return;
      askedRef.current = data.url;
      setAsked(data.url);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const openExternal = () =>
    ipc
      .pageOpenExternal(projectId, path)
      .catch((e: unknown) => notify(`Could not open ${title}: ${toIpcError(e).message}`));

  return (
    <div className="documents__html">
      <div className="documents__html-bar">
        {dirty && (
          <span className="documents__html-note" role="status">
            Showing the saved file; save to see your changes.
          </span>
        )}
        {running && (
          <button type="button" onClick={() => setReloads((n) => n + 1)}>
            Reload
          </button>
        )}
        <button type="button" onClick={() => void openExternal()}>
          Open in browser
        </button>
      </div>
      {running && asked !== null && (
        // In the middle of the page area (T-UI-01). It does not take the focus: the page keeps it, and every further
        // request is still dropped while this one is asked.
        <DialogCard
          centred
          hostClassName="documents__html-ask-host"
          className="documents__html-ask"
          tone="warning"
          label="Open link"
          title="The page asks to open a link"
          onEscape={() => answer(false)}
          actions={
            <>
              <DialogButton kind="success" onClick={() => answer(true)}>
                Open
              </DialogButton>
              <DialogButton onClick={() => answer(false)}>Cancel</DialogButton>
            </>
          }
        >
          <p>
            Open <code>{asked}</code> in your browser?
          </p>
        </DialogCard>
      )}
      {!running ? (
        // A gate in the middle of the document area (T-UI-01); no focus taken, the tab keeps it.
        <DialogCard
          centred
          hostClassName="documents__html-gate"
          tone={view.pageChanged ? "warning" : "info"}
          title={view.pageChanged ? `${title} changed on disk` : `Run ${title}?`}
          actions={
            <DialogButton kind="success" onClick={run}>
              Run page
            </DialogButton>
          }
        >
          {view.pageChanged ? (
            <p role="status">
              The file changed on disk since you ran {title}; it has not run again. Run page again
              to run the new version. A running page has no network access.
            </p>
          ) : (
            <p>
              {title} has not run. Its page, and any scripts in it, run only when you click Run
              page. A running page has no network access. In a project you trust (Settings ›
              Project), pages run when opened.
            </p>
          )}
        </DialogCard>
      ) : failed ? (
        <p className="documents__note" role="alert">
          Could not show {title}: {failed}
        </p>
      ) : (
        token && (
          <iframe
            ref={frame}
            key={`${shortHash(version)}:${reloads}`}
            className="documents__html-frame"
            title={`Rendered ${title}`}
            sandbox={SANDBOX}
            referrerPolicy="no-referrer"
            src={pageUrl(token, path, `${shortHash(version)}.${reloads}`)}
          />
        )
      )}
    </div>
  );
}
