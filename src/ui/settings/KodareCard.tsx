// Settings › This project › Kodare in this project (TASK-000111, DEC-000051; M8 REQ-INT-06, AC-M8-07): Kodare's parts
// of the project as one card of ordered steps — 1 AI workspace, 2 KODARE.md, 3 CLAUDE.md, 4 Initialize (Rebuild into
// Kodare's layout… for the older layout), 5 Share in Git. Each step shows its state and only its next action; a done
// step is one line, its details behind "Details". The previews and confirmations stay with their step (AC-M8-06: no
// change to an existing file without its diff; H9: Take ownership asks first). Reads only, until a button is pressed;
// Check again reads every part again. The steps' heading ids are the old sections' (settings-ai-workspace,
// settings-kodare-md, settings-claude-md), the card's the old Integration's (settings-project-integration).
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { AiwsStatus, EffectiveSettings } from "../../ipc/types";
import { ClaudeMdStep } from "../integration/ClaudeMdSection";
import { InitStep, olderLayout } from "../integration/IntegrationSection";
import { KodareMdStep } from "../integration/KodareSection";
import { integrationPaths } from "../integration/claudeMd";
import { useAiwsStatus } from "../useAiwsStatus";
import { AiwsStep } from "./AiWorkspaceSection";
import { Sub } from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { hasShareStep, ShareStep } from "./SharedConfigSection";

/** The project's AI workspace for the card: live from `services.aiws`, else read through the integration services. */
function useCardAiws(services: ProjectSettingsServices, projectId: string, check: number) {
  const live = useAiwsStatus(services.aiws, projectId);
  const [read, setRead] = useState<{ status: AiwsStatus | null; error: string | null }>({
    status: null,
    error: null,
  });
  const integration = services.integration;
  const hasLive = services.aiws !== undefined;
  useEffect(() => {
    if (hasLive || !integration) return;
    let alive = true;
    integration.aiwsStatus(projectId).then(
      (status) => alive && setRead({ status, error: null }),
      (e: unknown) => alive && setRead({ status: null, error: toIpcError(e).message }),
    );
    return () => {
      alive = false;
    };
  }, [hasLive, integration, projectId, check]);
  return hasLive ? { status: live, error: null } : read;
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
  // Another AI workspace, or its state changed (Create, a switch): the files' parts are read again (their blocks name
  // the AI workspace), as by Check again.
  const [moved, setMoved] = useState(0);
  const seen = useRef<string | null>(null);
  const where = status ? `${status.path}\0${status.state}` : null;
  useEffect(() => {
    if (where === null) return;
    if (seen.current !== null && seen.current !== where) setMoved((m) => m + 1);
    seen.current = where;
  }, [where]);
  const look = check + moved;
  const integration = services.integration;
  const [names, setNames] = useState(() => integrationPaths(false));
  useEffect(() => {
    if (!integration) return;
    let alive = true;
    integration.names(projectId).then(
      (n) => alive && setNames(n),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [integration, projectId, look]);
  const shared = useStore(services.store, (s) => s.byProject[projectId]?.shared ?? null);
  const init = integration?.init;
  const rebuild = init && integration?.rebuild ? { init, render: integration.rebuild } : undefined;
  // The blocks name the AI workspace's folders: written only into a usable one (as at project open).
  const blocked = status !== null && status.state !== "ok";
  const older = olderLayout(status);
  let k = 1;
  const nKodare = services.kodareMd ? ++k : 0;
  const nClaude = services.claudeMd ? ++k : 0;
  const nInit = init ? ++k : 0;
  const nShare = hasShareStep(services, shared) ? ++k : 0;
  const checkAgain = () => {
    setCheck((c) => c + 1);
    services.aiws?.refresh(projectId).catch(() => undefined);
  };
  return (
    <Sub
      id="settings-project-integration"
      title="Kodare in this project"
      more="Kodare's parts of this project, in order: where its AI workspace is, the working method in KODARE.md, Kodare's block in CLAUDE.md that points Claude Code to them, the initialization by Claude Code, and what of it goes to Git. Nothing is written until you press a step's button; a change to a file you have is shown first."
    >
      <div className="settings__steps">
        <AiwsStep
          n={1}
          projectId={projectId}
          services={services}
          settings={settings}
          status={status}
          error={aiws.error}
          rebuild={rebuild}
        />
        {services.kodareMd && (
          <KodareMdStep
            n={nKodare}
            projectId={projectId}
            drafts={services.kodareMd}
            open={services.openKodareMd}
            name={names.kodareMd}
            blocked={blocked}
            check={look}
          />
        )}
        {services.claudeMd && (
          <ClaudeMdStep
            n={nClaude}
            projectId={projectId}
            services={services.claudeMd}
            name={names.claudeMd}
            blocked={blocked}
            check={look}
          />
        )}
        {init && (
          <InitStep
            n={nInit}
            projectId={projectId}
            init={init}
            rebuild={rebuild}
            older={older}
            check={look}
          />
        )}
        {nShare > 0 && <ShareStep n={nShare} projectId={projectId} services={services} />}
      </div>
      <div className="settings__actions">
        <button type="button" onClick={checkAgain}>
          Check again
        </button>
      </div>
    </Sub>
  );
}
