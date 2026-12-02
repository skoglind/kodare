// The terminal gate's question in a terminal pane (T-INV-11, SEC-07; DEC-000013 `terminal_gate`): a card in place of
// the terminal, not a modal. Both panes show it; one answer covers both. "Trust and start" trusts the project (D-135)
// and starts the terminals; "Not now" leaves them stopped with "Start terminals" (this session only) and hides the
// trust notice in Documents for the session (the same question).
import { useStore } from "zustand";
import type { ProjectTrustStore } from "../state/projectTrust";
import type { TerminalGateStore } from "../state/terminalGate";
import { DialogButton, DialogCard } from "../ui/common/DialogCard";

/** What starting the terminals in a folder runs, said where the user decides. */
export const GATE_MEANS =
  "Kodare has not opened this folder before. Starting its terminals runs your shell's start-up files here, and " +
  "Claude Code reads the folder's own settings: a Git-aware prompt, direnv or a project hook may run code from the " +
  "folder. Trusting the project also lets its HTML pages run when opened. Trust it only if you trust its files.";

export function TerminalGateCard({
  projectId,
  gate,
  trust,
}: {
  projectId: string;
  gate: TerminalGateStore;
  trust: ProjectTrustStore;
}) {
  const entry = useStore(gate, (s) => s.byProject[projectId]);
  const trustBusy = useStore(trust, (s) => {
    const t = s.byProject[projectId];
    return t?.kind === "known" && t.busy;
  });
  // Not known yet: nothing starts and nothing is asked.
  if (!entry || entry.kind === "loading" || entry.kind === "allowed") return null;
  const busy = trustBusy || entry.busy;
  const trustAndStart = async () => {
    const trusted = await trust.getState().set(projectId, true);
    if (trusted) {
      gate.getState().allow(projectId);
      return;
    }
    const t = trust.getState().byProject[projectId];
    gate
      .getState()
      .failed(
        projectId,
        t?.kind === "known" && t.error ? t.error : "the project's trust could not be saved",
      );
  };
  const start = () => void gate.getState().start(projectId);
  const notNow = () => {
    gate.getState().notNow(projectId);
    trust.getState().dismiss(projectId);
  };
  const error = entry.kind === "error" ? entry.message : entry.error;
  const after = error && (
    <p className="dialog-card__error" role="alert">
      {entry.kind === "error" ? "Could not check the folder" : "Could not start the terminals"}:{" "}
      {error}
    </p>
  );
  if (entry.kind === "ask")
    return (
      <DialogCard
        tone="warning"
        centred
        className="terminal-gate"
        hostClassName="terminal-gate__host"
        title="Start the terminals in this folder?"
        onEscape={notNow}
        actions={
          <>
            <DialogButton kind="success" disabled={busy} onClick={() => void trustAndStart()}>
              Trust and start
            </DialogButton>
            {/* No autoFocus: the card may be in a background project, and both panes show it. */}
            <DialogButton onClick={notNow}>Not now</DialogButton>
          </>
        }
        after={after}
      >
        <p>{GATE_MEANS}</p>
      </DialogCard>
    );
  return (
    <DialogCard
      tone="info"
      centred
      className="terminal-gate terminal-gate--stopped"
      hostClassName="terminal-gate__host"
      title="The terminals have not been started"
      actions={
        <>
          <DialogButton kind="accent" disabled={busy} onClick={start}>
            Start terminals
          </DialogButton>
          <DialogButton disabled={busy} onClick={() => void trustAndStart()}>
            Trust and start
          </DialogButton>
        </>
      }
      after={after}
    >
      <p>
        {entry.kind === "error"
          ? "Kodare could not tell whether it knows this folder, so its terminals wait for you."
          : "Start them for this session only, or trust the project to start them whenever it opens."}
      </p>
    </DialogCard>
  );
}
