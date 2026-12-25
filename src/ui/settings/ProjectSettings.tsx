import { useEffect } from "react";
import { useStore } from "zustand";
import { Button } from "../common/Button";
import type {} from "../../ipc/types";
import { useAgent } from "../../state/agents";
import type { ProjectSettingsStore } from "../../state/projectSettingsStore";
import type { ProjectTrustStore } from "../../state/projectTrust";
import type { AiwsServices } from "../../session/aiwsActions";
import { trustMeans } from "../documents/TrustNotice";
import type { SettingsWriters } from "../../state/settingsWriters";
import type { ByAgent } from "../integration/agentFiles";
import type { ManagedFileServices } from "../integration/ManagedFileStep";
import type { IntegrationViewServices } from "../integration/IntegrationSection";
import type { SetupServices } from "../setup/setupOffer";
import { visible } from "../../text/visible";
import { Row } from "./fields";
import { ErrorLine, Loading } from "../common/loadStates";

export interface ProjectSettingsServices {
  store: ProjectSettingsStore;
  name(projectId: string): string;
  write: SettingsWriters["project"];
  /** Without it the view does not offer it. */
  kodareMd?: ManagedFileServices;
  /** Without it Settings offers no Open. */
  openKodareMd?(projectId: string): Promise<void>;
  /** Without it the view does not offer it. */
  agentMd?: ByAgent<ManagedFileServices>;
  /** Told when KODARE.md or an agent's own file changes on disk. */
  managedFilesChanged?(projectId: string, listener: () => void): (() => void) | undefined;
  /** Without it the view is not shown. */
  integration?: IntegrationViewServices;
  /** Without it the view does not offer it. */
  trust: ProjectTrustStore;
  /** Without it there is no Set up. */
  setup?: SetupServices;
  /** Without it the section shows the folder field only. */
  aiws?: AiwsServices;
  /** Adds the `config.json` exception to `.kodare/.gitignore` after the user saw `current`. */
  gitignoreShare?(projectId: string, current: string | null): Promise<void>;
  /**
   * Shares exactly `shared` of `.kodare/` in Git in the Kodare layout, after the user saw
   * `current`.
   */
  layoutShare?(projectId: string, shared: string[], current: string | null): Promise<void>;
}

/**
 * Trust is bound to the project's canonical root and given only by the user's explicit action; the
 * project's own files cannot change it. Revoking brings the gates back at once.
 */
export function ProjectTrustControl({
  projectId,
  trust,
}: {
  projectId: string;
  trust: ProjectTrustStore;
}) {
  const agent = useAgent(projectId).name;
  const entry = useStore(trust, (s) => s.byProject[projectId]);
  useEffect(() => {
    trust.getState().load(projectId);
  }, [trust, projectId]);
  if (!entry || entry.kind === "loading") return <Loading className="settings__note" />;
  if (entry.kind === "error")
    return (
      <ErrorLine>Could not read whether the project is trusted: {visible(entry.message)}</ErrorLine>
    );
  return (
    <div className="settings__trust">
      <Row
        label={entry.trusted ? "Trusted" : "Not trusted"}
        hint={entry.trusted ? visible(entry.root) : "Kodare asks each time"}
        live
        info={trustMeans(agent)}
      >
        <Button
          busy={entry.busy}
          onClick={() => void trust.getState().set(projectId, !entry.trusted)}
        >
          {entry.trusted ? "Revoke trust" : "Trust this project"}
        </Button>
      </Row>
      {entry.error && <ErrorLine>{visible(entry.error)}</ErrorLine>}
    </div>
  );
}
