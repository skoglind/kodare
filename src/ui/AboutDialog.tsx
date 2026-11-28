// About Kodare (T-M4-08): the version (with the build number and commit, T-UI-02) and the third-party licences that
// ship with the build (D-047), read from the `third-party-licenses.txt` the build puts next to index.html.
import { useEffect, useId, useState } from "react";
import { APP_BUILD, buildSummary, fullVersion, type AppBuild } from "../appBuild";
import { Dialog } from "./Dialog";

export const LICENSES_URL = "third-party-licenses.txt";
/** Kodare's website (downloads, news). */
export const WEBSITE_URL = "https://kodare.app";

type Licences = { status: "loading" } | { status: "loaded"; text: string } | { status: "error" };

export function AboutDialog({
  onClose,
  openUrl,
  load = () => fetch(LICENSES_URL).then((r) => (r.ok ? r.text() : Promise.reject(r.status))),
  build = APP_BUILD,
  onDiagnostics,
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
}) {
  const titleId = useId();
  const [licences, setLicences] = useState<Licences>({ status: "loading" });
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
      <p>
        {openUrl ? (
          <a
            href={WEBSITE_URL}
            onClick={(e) => {
              // Never navigates the app's own window: the system browser opens it.
              e.preventDefault();
              void openUrl(WEBSITE_URL);
            }}
          >
            kodare.app
          </a>
        ) : (
          WEBSITE_URL
        )}
      </p>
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
