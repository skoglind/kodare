import { useStore } from "zustand";
import { useAgent } from "../../state/agents";
import { asksTrust, type ProjectTrustStore } from "../../state/projectTrust";
import { gateAllows, type TerminalGateStore } from "../../state/terminalGate";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import { TextWithInfo } from "../common/Info";

const RISK =
  "Files in the project can then run code on your computer, so trust it only if you know where the project comes from.";

export const trustMeans = (agent: string) =>
  `${RISK} Terminals start by themselves, ${agent} reads the worklog, and pages and links open without asking.`;

/** A folder known from before the question, or started for this session only. */
const trustMeansRunning = (agent: string) =>
  `${RISK} Its terminals already run; next time they start by themselves, ${agent} reads the worklog, and pages and links open without asking.`;

const TRUST_COVERS =
  "What the project's own settings say then counts too: its Jira site, its AI workspace folder and its rules for " +
  "tasks. Its HTML pages still have no network access. In a folder that is new to Kodare it writes nothing of its own " +
  "until you trust it, so tabs and layout are not kept. Then it keeps them in .kodare/, outside Git. You can take the " +
  "trust back in Settings › Project.";

/** The first question about a new folder; the set-up (`SetupDialog`) comes after it. */
export function TrustNotice({
  projectId,
  trust,
  gate,
}: {
  projectId: string;
  trust: ProjectTrustStore;
  gate: TerminalGateStore;
}) {
  const agent = useAgent(projectId).name;
  const running = useStore(gate, (s) => gateAllows(s.byProject[projectId]));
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
          <Button
            kind="primary"
            busy={entry.busy}
            onClick={() => void trust.getState().set(projectId, true)}
          >
            Trust
          </Button>
          <Button onClick={later}>Not now</Button>
        </>
      }
      error={entry.error && `Could not trust the project: ${entry.error}`}
    >
      <p>
        <TextWithInfo
          text={(running ? trustMeansRunning : trustMeans)(agent)}
          label="More about trust"
          info={TRUST_COVERS}
        />
      </p>
    </DialogCard>
  );
}
