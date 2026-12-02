// About Kodare (T-M4-08): the version (with the build number and commit, T-UI-02) and the third-party licences that
// ship with the build (D-047), read from the `third-party-licenses.txt` the build puts next to index.html. "Check for
// updates" (T-INV-27, DEC-000016) asks kodare.app once per click, also while the automatic check is off.
import { useEffect, useId, useRef, useState } from "react";
import { APP_BUILD, buildSummary, fullVersion, type AppBuild } from "../appBuild";
import { toIpcError } from "../ipc/errors";
import type { UpdateCheck } from "../ipc/types";
import { updateHeadline, updateHow } from "../state/updateNotice";
import { Dialog } from "./Dialog";
import { ExternalLink, ISSUES_URL, MANUAL_URL, WEBSITE_URL } from "./ExternalLink";

export const LICENSES_URL = "third-party-licenses.txt";
export { WEBSITE_URL } from "./ExternalLink";

type Licences = { status: "loading" } | { status: "loaded"; text: string } | { status: "error" };

type Update =
  | { kind: "idle" }
  | { kind: "checking" }
  | { kind: "done"; check: UpdateCheck }
  | { kind: "failed"; message: string };

/** The result of "Check for updates" in words (the release page is a link beside it when there is one). */
export function updateResult(c: UpdateCheck): string {
  if (c.development) return `This is a development build; the latest release is ${c.latest}.`;
  if (c.available) return `${updateHeadline(c)} ${updateHow(c.install)}`;
  return `Kodare is up to date (the latest release is ${c.latest}).`;
}

export function AboutDialog({
  onClose,
  openUrl,
  load = () => fetch(LICENSES_URL).then((r) => (r.ok ? r.text() : Promise.reject(r.status))),
  build = APP_BUILD,
  onDiagnostics,
  checkUpdates,
}: {
  onClose(): void;
  /** Opens the website in the system browser; without it the address is shown as text. */
  openUrl?(url: string): Promise<void>;
  /** Reads the licence listing (tests pass their own). */
  load?: () => Promise<string>;
  /** Kodare's build (T-UI-02); the one fixed at build time unless a test passes its own. */
  build?: AppBuild;
  /** Opens "Copy diagnostics" (REQ-DIAG-01); without it the button is not shown. */
  onDiagnostics?(): void;
  /** Asks for the latest version once (`update_check(true)`, T-INV-27); without it the button is not shown. */
  checkUpdates?(): Promise<UpdateCheck | null>;
}) {
  const titleId = useId();
  const [licences, setLicences] = useState<Licences>({ status: "loading" });
  const [update, setUpdate] = useState<Update>({ kind: "idle" });
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const check = () => {
    if (!checkUpdates || update.kind === "checking") return;
    setUpdate({ kind: "checking" });
    checkUpdates().then(
      (c) =>
        live.current &&
        setUpdate(
          c ? { kind: "done", check: c } : { kind: "failed", message: "No answer was received." },
        ),
      (e) => live.current && setUpdate({ kind: "failed", message: toIpcError(e).message }),
    );
  };
  useEffect(() => {
    let live = true;
    load().then(
      (text) => live && setLicences({ status: "loaded", text }),
      () => live && setLicences({ status: "error" }),
    );
    return () => {
      live = false;
    };
    // Read once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Dialog role="dialog" labelId={titleId} onEscape={onClose} className="dialog--about">
      <p id={titleId} className="dialog__title">
        About Kodare
      </p>
      <p>Version {fullVersion(build)}</p>
      <p className="about__note">{buildSummary(build)}</p>
      <p>A project-based IDE around Claude Code.</p>
      <p>Author: Fredrik Skoglind</p>
      {/* The website, the manual and where to report a problem (T-INV-57, UX-04). */}
      <p className="about__links">
        <ExternalLink href={WEBSITE_URL} openUrl={openUrl}>
          kodare.app
        </ExternalLink>
        <ExternalLink href={MANUAL_URL} openUrl={openUrl}>
          Manual
        </ExternalLink>
        <ExternalLink href={ISSUES_URL} openUrl={openUrl}>
          Report a problem
        </ExternalLink>
      </p>
      <p className="about__note">
        No telemetry: Kodare collects nothing about you or how you use it. Diagnostics stay on this
        computer until you copy them.
      </p>
      {update.kind !== "idle" && (
        <p className="about__update" role="status">
          {update.kind === "checking"
            ? "Checking for a new version…"
            : update.kind === "failed"
              ? update.message
              : updateResult(update.check)}
          {update.kind === "done" && update.check.available && (
            <>
              {" "}
              {openUrl ? (
                <a
                  href={update.check.url}
                  onClick={(e) => {
                    e.preventDefault();
                    void openUrl(update.check.url);
                  }}
                >
                  Open the release page
                </a>
              ) : (
                update.check.url
              )}
            </>
          )}
        </p>
      )}
      <p className="about__heading">Third-party software</p>
      {licences.status === "loaded" ? (
        <pre className="about__licences" tabIndex={0} aria-label="Third-party licences">
          {licences.text}
        </pre>
      ) : (
        <p className="about__note">
          {licences.status === "loading"
            ? "Loading the licences…"
            : "The licence list is not available in this build (it is written by `npm run build`)."}
        </p>
      )}
      <div className="dialog__buttons">
        {checkUpdates && (
          <button
            type="button"
            disabled={update.kind === "checking"}
            title="Asks kodare.app once for the latest version; nothing about you or this computer is sent"
            onClick={check}
          >
            Check for updates
          </button>
        )}
        {onDiagnostics && (
          <button type="button" onClick={onDiagnostics}>
            Copy diagnostics…
          </button>
        )}
        <button type="button" autoFocus onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
