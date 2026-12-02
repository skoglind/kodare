// The one question per untrusted project (D-135, T-TRUST-01): a dialog card in the notice strip (TASK-000085) (warning colour, the
// text, then a green "Trust" and a neutral "Not now" below it; T-UI-01). Non-blocking: everything works untrusted,
// behind the per-action gates. "Not now" (or Escape in the card) hides it for this project for the rest of the
// session; Settings › Project shows the state and can trust or revoke at any time.
import { useStore } from "zustand";
import { asksTrust, type ProjectTrustStore } from "../../state/projectTrust";
import { DialogButton, DialogCard } from "../common/DialogCard";

/** What trusting a project means, shown where the user decides. */
export const TRUST_MEANS =
  // The terminals: T-INV-11 (SEC-07).
  "In a trusted project, the terminals start when it opens, HTML pages run when opened and their links " +
  "open in your browser without asking, and the " +
  "Jira site and AI workspace its settings name are used without a separate confirmation. Pages still have no " +
  "network access. Trust only projects whose files you trust; moving the project asks again.";

export function TrustNotice({ projectId, trust }: { projectId: string; trust: ProjectTrustStore }) {
  const asks = useStore(trust, (s) => asksTrust(s, projectId));
  const entry = useStore(trust, (s) => s.byProject[projectId]);
  if (!asks || entry?.kind !== "known") return null;
  const later = () => trust.getState().dismiss(projectId);
  return (
    <DialogCard
      tone="warning"
      className="trust-notice"
      label="Trust this project"
      title="Trust this project?"
      onEscape={later}
      actions={
        <>
          <DialogButton
            kind="success"
            disabled={entry.busy}
            onClick={() => void trust.getState().set(projectId, true)}
          >
            Trust
          </DialogButton>
          <DialogButton onClick={later}>Not now</DialogButton>
        </>
      }
      after={
        entry.error && (
          <p className="dialog-card__error" role="alert">
            Could not trust the project: {entry.error}
          </p>
        )
      }
    >
      <p>{TRUST_MEANS}</p>
    </DialogCard>
  );
}
