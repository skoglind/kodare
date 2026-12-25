import { Button } from "./common/Button";
import { useRead } from "./useRead";
import { APP_BUILD, buildSummary, fullVersion, type AppBuild } from "../appBuild";
import { DialogCard } from "./common/DialogCard";
import { ExternalLink, ISSUES_URL, MANUAL_URL, WEBSITE_URL } from "./ExternalLink";
import { LOADING_TEXT } from "../text/loading";

const LICENSES_URL = "third-party-licenses.txt";

type Licences = { status: "loading" } | { status: "loaded"; text: string } | { status: "error" };

export function AboutDialog({
  onClose,
  openUrl,
  load = () => fetch(LICENSES_URL).then((r) => (r.ok ? r.text() : Promise.reject(r.status))),
  build = APP_BUILD,
  onDiagnostics,
  onShortcuts,
}: {
  onClose(): void;
  openUrl?(url: string): Promise<void>;
  load?: () => Promise<string>;
  build?: AppBuild;
  onDiagnostics(): void;
  onShortcuts?(): void;
}) {
  const read = useRead(load, []);
  const licences: Licences = read.failed
    ? { status: "error" }
    : read.data === undefined
      ? { status: "loading" }
      : { status: "loaded", text: read.data };
  return (
    <DialogCard
      modal
      role="dialog"
      title="About Kodare"
      onEscape={onClose}
      className="dialog--about"
      actions={
        <>
          {onShortcuts && <Button onClick={onShortcuts}>Keyboard shortcuts</Button>}
          <Button onClick={onDiagnostics}>Copy diagnostics…</Button>
          <Button autoFocus onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <p>Version {fullVersion(build)}</p>
      <p className="about__note">{buildSummary(build)}</p>
      <p>Author: Fredrik Skoglind</p>
      <p className="about__note">
        MIT licence with the Commons Clause. An independent project, not affiliated with or endorsed
        by Anthropic.
      </p>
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
      <p className="about__note">No telemetry. Diagnostics stay on this computer.</p>
      <p className="about__heading">Third-party software</p>
      {licences.status === "loaded" ? (
        <pre className="about__licences" tabIndex={0} aria-label="Third-party licences">
          {licences.text}
        </pre>
      ) : (
        <p className="about__licences">
          {licences.status === "loading" ? LOADING_TEXT : "No licence list in this build"}
        </p>
      )}
    </DialogCard>
  );
}
