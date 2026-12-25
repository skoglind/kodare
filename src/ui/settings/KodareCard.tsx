// Reads only, until a button is pressed. The steps' heading ids are the ones links into Settings
// use.
import { useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { Button } from "../common/Button";
import { toIpcError } from "../../ipc/errors";
import type { AgentId, AiwsStatus, EffectiveSettings } from "../../ipc/types";
import { visible } from "../../text/visible";
import { ManagedFileStep } from "../integration/ManagedFileStep";
import { InitStep, olderLayout } from "../integration/IntegrationSection";
import { integrationPaths } from "../integration/agentFiles";
import { chosenAgent } from "../../state/projectSettingsStore";
import { agentInfo } from "../../state/agents";
import { runSetup, setupOffer, type SetupServices } from "../setup/setupOffer";
import { useAction } from "../useAction";
import { useAiwsStatus } from "../useAiwsStatus";
import { useRead } from "../useRead";
import { AiwsStep } from "./AiWorkspaceSection";
import { Sub } from "./fields";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { hasShareStep, ShareStep } from "./SharedConfigSection";
import { ErrorLine } from "../common/loadStates";

/** Live from `services.aiws`, else read through the integration services. */
function useCardAiws(services: ProjectSettingsServices, projectId: string, check: number) {
  const live = useAiwsStatus(services.aiws, projectId);
  const integration = services.integration;
  const hasLive = services.aiws !== undefined;
  const read = useRead(
    () => (hasLive || !integration ? Promise.resolve(null) : integration.aiwsStatus(projectId)),
    [hasLive, integration, projectId, check],
  );
  const error = read.failed ? toIpcError(read.error).message : null;
  const status = read.failed ? null : (read.data ?? null);
  return hasLive ? { status: live, error: null } : { status, error };
}

/** Whether Set up would create something. `check` changing looks again. */
function useNeedsSetup(
  setup: SetupServices | undefined,
  projectId: string,
  agent: AgentId,
  status: AiwsStatus | null,
  check: number,
): boolean {
  const fileMissing = useRead(
    async () =>
      setup !== undefined &&
      (
        await Promise.all([setup.kodareMd.read(projectId), setup.agentMd[agent]?.read(projectId)])
      ).includes(null),
    [setup, projectId, agent, check],
  ).data;
  if (!setup || !status || status.owner?.kind === "other" || status.heldBy) return false;
  return status.state === "missing" || (status.state === "ok" && fileMissing === true);
}

function SetUp({
  agent,
  projectId,
  setup,
  status,
  onDone,
}: {
  agent: string;
  projectId: string;
  setup: SetupServices;
  status: AiwsStatus;
  onDone(): void;
}) {
  const { busy, error, run } = useAction();
  const offer = setupOffer(status, null) ?? { kind: "new", path: status.path };
  return (
    <>
      <p className="settings__kodare-text">{agent} does not know about them here yet.</p>
      <div className="settings__actions">
        <Button
          kind="primary"
          busy={busy}
          onClick={() =>
            run(
              () => runSetup(projectId, offer, setup),
              (done) => {
                setup.offers.getState().dismiss(projectId);
                setup.notify(done);
                onDone();
              },
            )
          }
        >
          Set up
        </Button>
        <span className="settings__note">
          Creates what is missing. Your own files stay as they are.
        </span>
      </div>
      {error !== null && <ErrorLine>Could not set it up: {visible(error)}</ErrorLine>}
    </>
  );
}

export function KodareCard({
  projectId,
  services,
  settings,
}: {
  projectId: string;
  services: ProjectSettingsServices;
  settings: EffectiveSettings | null;
}) {
  const [check, setCheck] = useState(0);
  const aiws = useCardAiws(services, projectId, check);
  const status = aiws.status;
  // Another AI workspace, or its state changed: the files' parts are read again (their blocks name
  // it), as by Check again.
  const [moved, setMoved] = useState(0);
  const seen = useRef<string | null>(null);
  const where = status ? `${status.path}\0${status.state}` : null;
  useEffect(() => {
    if (where === null) return;
    if (seen.current !== null && seen.current !== where) setMoved((m) => m + 1);
    seen.current = where;
  }, [where]);
  useEffect(
    () => services.managedFilesChanged?.(projectId, () => setMoved((m) => m + 1)),
    [services, projectId],
  );
  const look = check + moved;
  const integration = services.integration;
  const defaultNames = useMemo(() => integrationPaths(false), []);
  const names =
    useRead(
      () => (integration ? integration.names(projectId) : Promise.resolve(undefined)),
      [integration, projectId, look],
    ).data ?? defaultNames;
  const shared = useStore(services.store, (s) => s.byProject[projectId]?.shared ?? null);
  const agent = useStore(services.store, (s) => chosenAgent(s, projectId));
  const { name: agentName, instructions: agentFile } = agentInfo(agent);
  const agentMd = services.agentMd?.[agent];
  const init = integration?.init;
  // The blocks name the AI workspace's folders: written only into a usable one.
  const blocked = status !== null && status.state !== "ok";
  const older = olderLayout(status);
  const needsSetup = useNeedsSetup(services.setup, projectId, agent, status, look);
  let k = 1;
  const nKodare = services.kodareMd ? ++k : 0;
  const nAgent = agentMd && agentFile ? ++k : 0;
  const nInit = init ? ++k : 0;
  const nShare = hasShareStep(services, shared) ? ++k : 0;
  const checkAgain = () => {
    setCheck((c) => c + 1);
    services.aiws?.refresh(projectId).catch(() => undefined);
  };
  return (
    <Sub id="settings-project-integration" title="Kodare in this project">
      <p className="settings__kodare-text">
        Tasks, decisions and a worklog that you and {agentName} share.
      </p>
      {needsSetup && (
        <SetUp
          agent={agentName}
          projectId={projectId}
          setup={services.setup!}
          status={status!}
          onDone={checkAgain}
        />
      )}
      <div className="settings__steps">
        <AiwsStep
          n={1}
          projectId={projectId}
          services={services}
          settings={settings}
          status={status}
          error={aiws.error}
        />
        {services.kodareMd && (
          <ManagedFileStep
            agent={agentName}
            file="KODARE.md"
            n={nKodare}
            projectId={projectId}
            services={services.kodareMd}
            open={services.openKodareMd}
            name={names.kodareMd}
            blocked={blocked}
            check={look}
            rules={integration?.rules}
            init={init}
            update={integration?.kodareMdUpdate}
          />
        )}
        {agentMd && agentFile && (
          <ManagedFileStep
            agent={agentName}
            key={agent}
            file={agentFile.name}
            n={nAgent}
            projectId={projectId}
            services={agentMd}
            name={names.agentMd[agent]}
            blocked={blocked}
            check={look}
            init={init}
            update={integration?.agentMdUpdate?.[agent]}
          />
        )}
        {init && (
          <InitStep
            n={nInit}
            projectId={projectId}
            init={init}
            older={older}
            later={needsSetup}
            check={look}
          />
        )}
        {nShare > 0 && <ShareStep n={nShare} projectId={projectId} services={services} />}
      </div>
      <div className="settings__actions">
        <Button onClick={checkAgain}>Check again</Button>
      </div>
    </Sub>
  );
}
