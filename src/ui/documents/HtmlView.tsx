// The frame has scripts but no same-origin, top navigation, popups or forms: an opaque origin that
// reaches neither Tauri's IPC nor Kodare's storage or window. A page of an untrusted project never
// runs before its "Run page" click, and a new version on disk waits for a new click; trust drops
// the two questions, not the sandbox or the CSP.
import { useEffect, useRef, useState } from "react";
import type { Ipc } from "../../ipc/commands";
import { toIpcError } from "../../ipc/errors";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import { visible } from "../../text/visible";
import { openExternal as openInBrowser } from "./linkQuestion";
import { isExternalUrl } from "../../state/links";
import { tabView, viewsOf } from "../../state/viewState";
import { ErrorLine } from "../common/loadStates";

/**
 * `base` is the backend's prefix (origin and token); each wire-path component is percent-encoded.
 */
const pageUrl = (base: string, path: string, version: string): string =>
  `${base}/${path.split("/").map(encodeURIComponent).join("/")}?v=${encodeURIComponent(version)}`;

/** FNV-1a, hex. */
function shortHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

/** Never add same-origin, top navigation, popups or forms. */
const SANDBOX = "allow-scripts";

/** One `<document id>=<mtime:size>` line per open document ("" while loading). */
function versionsOf(version: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of version.split("\n")) {
    const at = line.lastIndexOf("=");
    if (at >= 0) map.set(line.slice(0, at), line.slice(at + 1));
  }
  return map;
}

/** Documents opened or closed since, or still loading, change nothing. */
export function pageChanged(ranWith: string, version: string): boolean {
  const now = versionsOf(version);
  for (const [id, was] of versionsOf(ranWith)) {
    const is = now.get(id);
    if (was !== "" && is !== undefined && is !== "" && is !== was) return true;
  }
  return false;
}

/**
 * A file that loaded after Run page is compared from its first version on: it is what the page
 * loaded.
 */
function pageKnown(ranWith: string, version: string): string {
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
  tabKey: string;
  path: string;
  title: string;
  /** Changes when a file the page loads changed on disk. */
  version: string;
  /** Unsaved changes are not shown: the page is the file on disk. */
  dirty: boolean;
  ipc: Pick<Ipc, "pageToken" | "pageOpenExternal" | "openUrl">;
  notify(text: string): void;
  /** No gate, no link question. False while unknown. */
  trusted?: boolean;
}) {
  const [token, setToken] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reloads, setReloads] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  // The run state lives in the tab's view state, which outlives this component.
  const [, setRan] = useState(0);
  const view = tabView(projectId, tabKey);
  // Updated during render on purpose; every step is idempotent. Trust revoked while the view is
  // shown puts the page back behind the gate.
  const wasTrusted = useRef(trusted);
  const revoked = wasTrusted.current && !trusted;
  wasTrusted.current = trusted;
  if (revoked) {
    view.pageRun = undefined;
    view.pageChanged = false;
  }
  if (view.pageRun !== undefined && pageChanged(view.pageRun, version)) {
    // Sticky until a new click, also when the changed file is closed afterwards.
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
  const [asked, setAsked] = useState<string | null>(null);
  const askedRef = useRef<string | null>(null);
  const answer = (open: boolean) => {
    const url = askedRef.current;
    askedRef.current = null;
    setAsked(null);
    if (open && url) openLink.current(url);
  };
  const openLink = useRef<(url: string) => void>(() => undefined);
  openLink.current = (url: string) => {
    openInBrowser((u) => ipc.openUrl(u), notify, url);
  };
  // React keeps the component when only the props change: another page's question is not this
  // one's.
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

  // The backend's link script posts them.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const data = e.data as { kodarePage?: unknown; url?: unknown } | null;
      if (data?.kodarePage !== "open" || typeof data.url !== "string") return;
      if (!isExternalUrl(data.url)) return;
      // Only after the user clicked into the page (it has the focus), so a page cannot even ask by
      // itself.
      if (document.activeElement !== frame.current) return;
      // The scheme is checked above and again in the backend.
      if (trustedRef.current) {
        openLink.current(data.url);
        return;
      }
      // Kodare cannot see clicks inside the frame, and the page's script could fake any it reports:
      // every open is confirmed outside the frame, with the URL in full. While one is asked,
      // further requests are dropped, so the page cannot swap its URL.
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
            Save to see your changes
          </span>
        )}
        {running && <Button onClick={() => setReloads((n) => n + 1)}>Reload</Button>}
        <Button onClick={() => void openExternal()}>Open in browser</Button>
      </div>
      {running && asked !== null && (
        // It does not take the focus: the page keeps it.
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
              <Button kind="primary" onClick={() => answer(true)}>
                Open
              </Button>
              <Button onClick={() => answer(false)}>Cancel</Button>
            </>
          }
        >
          <p>
            Open <code>{visible(asked)}</code> in your browser?
          </p>
        </DialogCard>
      )}
      {!running ? (
        // No focus taken: the tab keeps it.
        <DialogCard
          centred
          hostClassName="documents__html-gate"
          tone={view.pageChanged ? "warning" : "info"}
          title={view.pageChanged ? `${title} changed on disk` : `Run ${title}?`}
          actions={
            <Button kind="primary" onClick={run}>
              Run page
            </Button>
          }
        >
          {view.pageChanged ? (
            <p role="status">
              The new version has not run. Its scripts run without network access.
            </p>
          ) : (
            <p>Its scripts run without network access.</p>
          )}
        </DialogCard>
      ) : failed ? (
        <ErrorLine className="documents__note">
          Could not show {title}: {failed}
        </ErrorLine>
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
