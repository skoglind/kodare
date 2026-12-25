// In place of a terminal that may not start yet. The questions are asked at the top of the window only: whether the
// project is trusted (`TrustNotice`), which starts the terminals, then whether to set it up (`SetupDialog`), which
// the agent alone waits for.
import { useStore } from "zustand";
import { useAgent } from "../state/agents";
import { asksTrust, type ProjectTrustStore } from "../state/projectTrust";
import type { TerminalGateStore } from "../state/terminalGate";
import type { SetupOffersStore } from "../ui/setup/setupOffer";
import { Button } from "../ui/common/Button";
import { DialogCard } from "../ui/common/DialogCard";

const Waiting = ({ text }: { text: string }) => (
  <div className="dialog-card-host terminal-gate__host">
    <p className="terminal-gate terminal-gate--waiting">{text}</p>
  </div>
);

/** Nothing while it is not known yet whether the set-up is asked about. */
export function SetupWaitCard({
  projectId,
  offers,
}: {
  projectId: string;
  offers: SetupOffersStore;
}) {
  const asks = useStore(offers, (s) => Boolean(s.byProject[projectId]));
  const { name } = useAgent(projectId);
  return asks ? <Waiting text={`${name} starts when you have answered above.`} /> : null;
}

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
  const asks = useStore(trust, (s) => asksTrust(s, projectId));
  const { name } = useAgent(projectId);
  const known = useStore(trust, (s) => s.byProject[projectId]?.kind);
  if (!entry || entry.kind === "loading" || entry.kind === "allowed" || known === "loading")
    return null;
  if (asks) return <Waiting text="Waiting for your answer above." />;
  const error = entry.kind === "error" ? entry.message : entry.error;
  return (
    <DialogCard
      tone="info"
      centred
      className="terminal-gate"
      hostClassName="terminal-gate__host"
      title="Terminals not started"
      actions={
        <>
          <Button
            kind="primary"
            busy={entry.busy}
            onClick={() => void gate.getState().start(projectId)}
          >
            Start terminals
          </Button>
          {known === "known" && (
            <Button onClick={() => trust.getState().ask(projectId)}>Trust…</Button>
          )}
        </>
      }
      error={
        error &&
        `${entry.kind === "error" ? "Could not check the folder" : "Could not start the terminals"}: ${error}`
      }
    >
      <p>
        You can start them for now without trusting the project. Your shell and {name} can still run
        code from its files.
      </p>
    </DialogCard>
  );
}
