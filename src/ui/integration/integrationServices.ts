// Every write goes through the documents' save (baseline, backup).
import { createStore } from "zustand/vanilla";
import type { Ipc } from "../../ipc/commands";
import { toIpcError } from "../../ipc/errors";
import type { AgentId, Baseline, RootKind, RuleUpdate } from "../../ipc/types";
import { agentOf, projectAgents } from "../../state/agents";
import { isKodareLayout } from "../../state/aiwsView";
import { chosenAgent, type ProjectSettingsStore } from "../../state/projectSettingsStore";
import type { ClaudeInput } from "../../terminal/claudeInput";
import { createSetupOffers, setupOffer, type SetupServices } from "../setup/setupOffer";
import { blockAiwsDir, byAgent, integrationPaths } from "./agentFiles";
import type { ManagedFileServices } from "./ManagedFileStep";
import type { NoticeAction } from "../../state/notices";
import { agentRuns } from "./initDelivery";
import { INIT_SECTION, onProjectOpen } from "./integration";
import type { IntegrationViewServices } from "./IntegrationSection";
import { IDE_MD_BLOCK, KODARE_MD_VERSION, renderIdeMd } from "./kodareMd";

interface IntegrationDeps {
  ipc: Ipc;
  projectSettings: ProjectSettingsStore;
  claudeInput: Pick<ClaudeInput, "upperState" | "sendPrompt" | "startWithPrompt">;
  /** The project's settings and AI workspace are read again. */
  refresh(projectId: string): Promise<void>;
  copy(text: string): Promise<void>;
  notify(text: string, action?: NoticeAction): void;
  /** Opens the project's Settings at a section of theirs. */
  openSettings(projectId: string, section: string): void;
}

export function createIntegration({
  ipc,
  projectSettings,
  claudeInput,
  refresh,
  copy,
  notify,
  openSettings,
}: IntegrationDeps) {
  const names = async (id: string) => integrationPaths(isKodareLayout(await ipc.aiwsStatus(id)));
  /** Null when it is not there. */
  const readManaged = async (id: string, path: string, root?: RootKind) => {
    try {
      const file = await ipc.fsReadFile(id, path, true, root);
      if (file.kind !== "text") throw new Error(`${path} is not a text file`);
      return { text: file.text, baseline: file.baseline };
    } catch (e) {
      if (toIpcError(e).kind === "NotFound") return null;
      throw e;
    }
  };
  /** A missing folder of its path (`.claude/`) is created first. */
  const writeManaged = async (
    id: string,
    path: string,
    text: string,
    baseline: Baseline | null,
  ) => {
    if ((await ipc.projectTrustStatus(id)).held)
      throw new Error("Trust the project first: Kodare writes nothing in it before that");
    const slash = path.lastIndexOf("/");
    if (slash > 0 && baseline === null) {
      try {
        await ipc.fsCreateDir(id, "", path.slice(0, slash));
      } catch (e) {
        if (toIpcError(e).kind !== "AlreadyExists") throw e;
      }
    }
    return ipc.fsWriteFile(id, path, text, { expected: baseline });
  };

  /**
   * The window's description, a managed block of its own next to KODARE.md. A block changed by hand
   * or broken is left alone.
   */
  const planIdeMd = async (id: string) => {
    const path = `${blockAiwsDir(await ipc.aiwsStatus(id))}/IDE.md`;
    const read = await readManaged(id, path);
    const plan = await ipc.managedBlockPlan(
      read?.text ?? "",
      IDE_MD_BLOCK,
      KODARE_MD_VERSION,
      renderIdeMd(),
      "top",
    );
    return { path, read, plan };
  };
  /** Offered like the rule files. */
  const ideMdUpdates = async (id: string): Promise<RuleUpdate[]> => {
    const { path, read, plan } = await planIdeMd(id);
    const { state, next } = plan;
    // Not one of this version: another platform's shortcuts, which two machines would change back
    // and forth.
    if (state.kind !== "updateAvailable" || state.installed >= KODARE_MD_VERSION) return [];
    if (next === null || read === null) return [];
    const versions = { onDisk: state.installed, bundled: KODARE_MD_VERSION };
    const { sha256 } = read.baseline;
    return [{ path, root: "project", ...versions, edited: false, sha256, content: next }];
  };
  /** Best effort, with KODARE.md. */
  const refreshIdeMd = async (id: string): Promise<void> => {
    try {
      const { path, read, plan } = await planIdeMd(id);
      if (plan.next === null || plan.next === read?.text) return;
      await writeManaged(id, path, plan.next, read?.baseline ?? null);
    } catch {
      // The AI workspace may be outside the project or not writable: KODARE.md is what matters.
    }
  };
  const kodareMd = {
    read: async (id) => readManaged(id, (await names(id)).kodareMd),
    write: async (id, text, baseline) => {
      const out = await writeManaged(id, (await names(id)).kodareMd, text, baseline);
      if (out.kind === "saved") await refreshIdeMd(id);
      return out;
    },
    plan: (id, text) => ipc.kodareMdPlan(id, text),
  } satisfies ManagedFileServices;
  const agentMd = byAgent((agent, file): ManagedFileServices => {
    const path = async (id: string) =>
      isKodareLayout(await ipc.aiwsStatus(id)) ? file.inLayout : file.name;
    return {
      read: async (id) => readManaged(id, await path(id)),
      write: async (id, text, baseline) => writeManaged(id, await path(id), text, baseline),
      plan: (id, text) => ipc.agentMdPlan(id, agent, text),
    };
  });
  const fillAsked = createStore<string | null>(() => null);
  const integration: IntegrationViewServices = {
    aiwsStatus: (id) => ipc.aiwsStatus(id),
    kodareMd,
    agentMd,
    rules: {
      updates: async (id) => [
        ...(await ipc.aiwsRuleUpdates(id)),
        ...(await ideMdUpdates(id).catch(() => [])),
      ],
      read: readManaged,
      write: (id, path, root, text, baseline) =>
        ipc.fsWriteFile(id, path, text, { expected: baseline, root }),
      render: (id, path) => ipc.aiwsRuleUpdateRender(id, path),
    },
    names,
    init: {
      status: (id) => ipc.initStatus(id),
      render: (id) => ipc.initPromptRender(id),
      upperState: (id) => claudeInput.upperState(id),
      send: (id, line, paths) => claudeInput.sendPrompt(id, line, paths),
      start: (id, line, paths) => claudeInput.startWithPrompt(id, line, paths),
      delivered: (id, how) => ipc.initDelivered(id, how),
      copy,
      asked: fillAsked,
    },
    kodareMdUpdate: {
      render: (id, text) => ipc.kodareMdUpdateRender(id, text),
      // Not by Claude Code: IDE.md is Kodare's own.
      delivered: (id) => refreshIdeMd(id),
    },
    agentMdUpdate: byAgent((agent) => ({
      render: (id, text) => ipc.agentMdUpdateRender(id, agent, text),
    })),
  };
  const setup: SetupServices = {
    offers: createSetupOffers(),
    aiwsCreate: (id, path) => ipc.aiwsCreate(id, path),
    aiwsInitStructure: (id, path) => ipc.aiwsInitStructure(id, path),
    kodareMd,
    agentMd,
    names,
    projectSettings,
    refresh,
    notify,
    fillIn: (id) => {
      fillAsked.setState(id, true);
      openSettings(id, INIT_SECTION);
    },
    claudeRuns: (id) => agentRuns(claudeInput.upperState(id), agentOf(id)),
  };
  /** Its AI workspace is missing, or `.kodare/` is not set up yet. */
  const checkSetup = async (id: string) => {
    try {
      const aiws = await ipc.aiwsStatus(id);
      let entries: string[] | null = null;
      if (aiws.state === "ok" && isKodareLayout(aiws))
        // Asked by name: a listing leaves `.kodare/` out, and the AI workspace root refuses a
        // folder in the project.
        entries = (
          await Promise.all(
            ["decisions", "tasks"].map((name) =>
              ipc.fsStat(id, `.kodare/${name}`).then(
                () => [name],
                (e: unknown) => {
                  if (toIpcError(e).kind === "NotFound") return [];
                  throw e;
                },
              ),
            ),
          )
        ).flat();
      setup.offers.getState().offer(id, setupOffer(aiws, entries));
    } catch {
      // Not asked: the Settings card says what is wrong.
      setup.offers.getState().offer(id, null);
    }
  };

  /** The agent whose file was last looked at, in each project. */
  const looked = new Map<string, { agent: AgentId; name: string }>();
  const look = (id: string, name: string) => {
    const agent =
      projectAgents.getState().byProject[id] ?? chosenAgent(projectSettings.getState(), id);
    if (looked.get(id)?.agent === agent) return;
    looked.set(id, { agent, name });
    void onProjectOpen(id, { ...integration, agent, projectName: () => name, notify });
  };
  // Another agent, started later, reads another file.
  projectAgents.subscribe(({ byProject }) => {
    for (const [id, { name }] of looked) if (byProject[id]) look(id, name);
  });

  return {
    integration,
    setup,
    /** The user trusts the project, now or since before: asks about the set-up when it is needed. */
    projectTrusted: (id: string) => void checkSetup(id),
    /** With its settings read. Says in at most one notice what needs the user; nothing is written. */
    projectOpened(id: string, name: string) {
      looked.delete(id);
      look(id, name);
    },
  };
}
