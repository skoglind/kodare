// "Copy diagnostics" (REQ-DIAG-01, D-154): shows the exact text first — version, system and the newest entries of the
// local error log, redacted by the backend — and copies it only on the user's click. Nothing is sent anywhere.
import { useEffect, useId, useState } from "react";
import { Dialog } from "./Dialog";

export interface DiagnosticsServices {
  /** The redacted report text. */
  report(): Promise<string>;
  /** Puts the text on the clipboard. */
  copy(text: string): Promise<void>;
}

type Report =
  { status: "loading" } | { status: "loaded"; text: string } | { status: "error"; message: string };

export function DiagnosticsDialog({
  services,
  onClose,
}: {
  services: DiagnosticsServices;
  onClose(): void;
}) {
  const titleId = useId();
  const [report, setReport] = useState<Report>({ status: "loading" });
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  useEffect(() => {
    let live = true;
    services.report().then(
      (text) => live && setReport({ status: "loaded", text }),
      (e: unknown) => live && setReport({ status: "error", message: String(e) }),
    );
    return () => {
      live = false;
    };
    // Gathered once per opening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const copy = (text: string) => {
    services.copy(text).then(
      () => setCopied("yes"),
      () => setCopied("failed"),
    );
  };
  return (
    <Dialog role="dialog" labelId={titleId} onEscape={onClose} className="dialog--about">
      <p id={titleId} className="dialog__title">
        Copy diagnostics
      </p>
      <p className="about__note">
        This is exactly the text that will be copied: Kodare's version, your system and the newest
        errors from Kodare's local log, with tokens and home folder paths removed. Nothing is sent
        anywhere — paste it into a bug report yourself if you want to.
      </p>
      {report.status === "loaded" ? (
        <pre className="about__licences" tabIndex={0} aria-label="Diagnostics text">
          {report.text}
        </pre>
      ) : (
        <p className="about__note">
          {report.status === "loading"
            ? "Gathering diagnostics…"
            : `Diagnostics could not be gathered: ${report.message}`}
        </p>
      )}
      {copied !== "no" && (
        <p className="about__note" role="status">
          {copied === "yes" ? "Copied to the clipboard." : "Could not copy to the clipboard."}
        </p>
      )}
      <div className="dialog__buttons">
        <button
          type="button"
          disabled={report.status !== "loaded"}
          onClick={() => report.status === "loaded" && copy(report.text)}
        >
          Copy
        </button>
        <button type="button" autoFocus onClick={onClose}>
          Close
        </button>
      </div>
    </Dialog>
  );
}
