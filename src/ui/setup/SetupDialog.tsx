// Not modal: it covers nothing, and only the agent waits for the answer. "Later" (or Escape) is remembered for the
// project. A project that is not trusted is not asked.
import { useStore } from "zustand";
import { agentInfo } from "../../state/agents";
import { chosenAgent } from "../../state/projectSettingsStore";
import { isTrusted, type ProjectTrustStore } from "../../state/projectTrust";
import { visible } from "../../text/visible";
import { Button } from "../common/Button";
import { DialogCard } from "../common/DialogCard";
import { integrationPaths } from "../integration/agentFiles";
import { useAction } from "../useAction";
import { runSetup, type SetupServices } from "./setupOffer";

export function SetupDialog({
  projectId,
  name,
  services,
  trust,
}: {
  projectId: string;
  name: string;
  services: SetupServices;
  trust: ProjectTrustStore;
}) {
  const trusted = useStore(trust, (s) => isTrusted(s.byProject[projectId]));
  const offer = useStore(services.offers, (s) => s.byProject[projectId] ?? null);
  const agent = useStore(services.projectSettings, (s) => chosenAgent(s, projectId));
  const { busy, error, run } = useAction();
  if (!offer || !trusted) return null;
  const inLayout = integrationPaths(true).agentMd[agent];
  const own = integrationPaths(false).agentMd[agent];
  const later = () => services.offers.getState().later(projectId);
  const setUp = () =>
    run(
      () => runSetup(projectId, offer, services),
      (done) => {
        services.offers.getState().dismiss(projectId);
        services.notify(done, {
          label: "Fill it in…",
          run: () => services.fillIn(projectId),
          stays: true,
        });
      },
    );
  return (
    <DialogCard
      tone="info"
      className="setup-offer"
      title={`Set up “${name}” for Kodare?`}
      onEscape={later}
      actions={
        <>
          <Button kind="primary" busy={busy} onClick={setUp}>
            Set up
          </Button>
          <Button busy={busy} onClick={later}>
            Later
          </Button>
        </>
      }
      error={error && `Could not set it up: ${error}`}
    >
      {offer.kind === "new" ? (
        <p>
          {agentInfo(agent).name} then keeps the project&apos;s tasks here, asks you for decisions,
          and writes a worklog, so that the next session knows where the last one stopped. Kodare
          adds them to <code>.kodare/</code>
          {inLayout && (
            <>
              , and a few lines to <code>{inLayout}</code>
            </>
          )}
          . Your own files are not changed, and nothing goes to Git until you share it. After Later
          you find it in Settings › Project.
        </p>
      ) : (
        <p>
          The project&apos;s settings keep its tasks, decisions and worklog in{" "}
          <code>{visible(offer.shown)}</code>, which does not exist. Kodare creates it, and{" "}
          {own ? `KODARE.md and ${own} where they are` : "KODARE.md where it is"} missing. Nothing
          that exists is changed.
        </p>
      )}
    </DialogCard>
  );
}
