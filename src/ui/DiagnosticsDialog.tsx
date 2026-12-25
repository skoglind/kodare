import { useState } from "react";
import { Button } from "./common/Button";
import { errorText } from "../ipc/errors";
import { useRead } from "./useRead";
import { DialogCard } from "./common/DialogCard";
import { LOADING_TEXT } from "../text/loading";

export interface DiagnosticsServices {
  report(): Promise<string>;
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
  const read = useRead(() => services.report(), []);
  const report: Report = read.failed
    ? { status: "error", message: errorText(read.error) }
    : read.data === undefined
      ? { status: "loading" }
      : { status: "loaded", text: read.data };
  const [copied, setCopied] = useState<"no" | "yes" | "failed">("no");
  const copy = (text: string) => {
    services.copy(text).then(
      () => setCopied("yes"),
      () => setCopied("failed"),
    );
  };
  return (
    <DialogCard
      modal
      role="dialog"
      title="Copy diagnostics"
      onEscape={onClose}
      className="dialog--about"
      actions={
        <>
          <Button
            kind="primary"
            disabled={report.status !== "loaded"}
            onClick={() => report.status === "loaded" && copy(report.text)}
          >
            Copy
          </Button>
          <Button autoFocus onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <p className="about__note">Tokens and home folder paths are removed. Nothing is sent.</p>
      {report.status === "loaded" ? (
        <pre className="about__licences" tabIndex={0} aria-label="Diagnostics text">
          {report.text}
        </pre>
      ) : (
        <p className="about__licences">
          {report.status === "loading"
            ? LOADING_TEXT
            : `Could not gather diagnostics: ${report.message}`}
        </p>
      )}
      {copied !== "no" && (
        <p className="about__note" role="status">
          {copied === "yes" ? "Copied" : "Could not copy"}
        </p>
      )}
    </DialogCard>
  );
}
