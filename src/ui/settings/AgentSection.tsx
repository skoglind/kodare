// The agent that the upper terminal starts: one for all projects, and a project's own.
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { AgentId } from "../../ipc/types";
import { AGENTS, agentInfo, useAgent, wordsOf } from "../../state/agents";
import { Button } from "../common/Button";
import { Dropdown } from "../common/Dropdown";
import { useTrusted } from "../useTrusted";
import { createProjectAutosave, Row, Sub, withState, type OnState, type Save } from "./fields";
import { OwnChoice, UNTIL_TRUSTED } from "./OwnChoice";
import type { ProjectSettingsServices } from "./ProjectSettings";
import type { SettingsViewServices } from "./services";

const KEY = "terminal.agent";
const INFO =
  "The program that the upper terminal starts. A terminal that runs keeps its agent until it is restarted.";
const OPTIONS = AGENTS.map(({ id, name }) => ({ value: id, label: name }));

/** What the user has to know of it; an agent that can do all needs no line. */
function limits(id: AgentId): string | undefined {
  const agent = agentInfo(id);
  const { name, abilities } = agent;
  if (abilities.told) return wordsOf(agent).asksFirst;
  return abilities.state
    ? `Kodare sees what ${name} does, but tells it nothing so far`
    : `Kodare only starts ${name} so far`;
}

/** Nothing to choose, no row: no other than Claude Code is installed or chosen. */
function useChoice(services: SettingsViewServices, chosen: readonly (AgentId | null)[]): boolean {
  const read = services.agents?.installed;
  const [installed, setInstalled] = useState<readonly AgentId[]>([]);
  useEffect(() => {
    let gone = false;
    read?.().then(
      (ids) => !gone && setInstalled(ids),
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [read]);
  return [...installed, ...chosen].some((id) => id !== null && id !== "claude");
}

export function GlobalAgent({
  services,
  save,
  onState,
}: {
  services: SettingsViewServices;
  save: Save;
  onState: OnState;
}) {
  const value = useStore(services.store, (s) => s.settings?.terminal.agent) ?? "claude";
  if (!useChoice(services, [value])) return null;
  return (
    <Row label="For all projects" info={INFO} hint={limits(value)} live at={KEY}>
      <Dropdown
        label="Agent for all projects"
        value={value}
        options={OPTIONS}
        onChange={(v) => void withState(onState, KEY, () => save(KEY, v))}
      />
    </Row>
  );
}

export function ProjectAgent({
  services,
  project,
  projectId,
  onState,
}: {
  services: SettingsViewServices;
  project: ProjectSettingsServices;
  projectId: string;
  onState: OnState;
}) {
  const all = useStore(services.store, (s) => s.settings?.terminal.agent) ?? "claude";
  const own = useStore(project.store, (s) => s.byProject[projectId]?.shared?.agent) ?? null;
  const next = useStore(project.store, (s) => s.byProject[projectId]?.settings?.terminal.agent);
  const trusted = useTrusted(project.trust, projectId);
  useAgent(projectId); // Drawn again when another has started.
  if (!useChoice(services, [all, own])) return null;
  const at = `project:${KEY}`;
  const save = createProjectAutosave(project, projectId);
  const running = services.agents?.running(projectId) ?? null;
  return (
    <Sub id="settings-project-agent" title="Agent">
      <Row
        label="In this project"
        info={INFO}
        hint={own !== null && !trusted ? UNTIL_TRUSTED : limits(own ?? all)}
        live
        at={at}
      >
        <OwnChoice
          label="Agent in this project"
          own={own}
          all={agentInfo(all).name}
          options={OPTIONS}
          onChange={(v) => void withState(onState, at, () => save(KEY, v))}
        />
      </Row>
      {running !== null && next !== undefined && running !== next && (
        <p className="settings__note" role="status">
          {`${agentInfo(running).name} runs until the terminal is restarted. `}
          <Button onClick={() => services.agents?.restart(projectId)}>Restart…</Button>
        </p>
      )}
    </Sub>
  );
}
