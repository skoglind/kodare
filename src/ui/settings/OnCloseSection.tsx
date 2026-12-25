import { useStore } from "zustand";
import type { AgentInfo, OnClose } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import { Dropdown } from "../common/Dropdown";
import { createProjectAutosave, Row, Sub, withState, type OnState, type Save } from "./fields";
import { OwnChoice, UNTIL_TRUSTED } from "./OwnChoice";
import type { ProjectSettingsServices } from "./ProjectSettings";
import type { SettingsViewServices } from "./services";
import { useTrusted } from "../useTrusted";

const KEY = "terminal.onClose";
const LABEL = "When Kodare closes";
const OPTIONS = [
  { value: "ask", label: "Ask" },
  { value: "keep", label: "Keep running" },
  { value: "end", label: "Save and end" },
] as const satisfies readonly { value: OnClose; label: string }[];

/** Also said when Kodare asks. */
export const ENDS_WITH_LOGOUT = "They end when you log out or restart the computer.";
export const afterLogout = (agent: string) => `${agent} then starts again from the worklog.`;

const infoOf = ({ name, abilities }: AgentInfo) =>
  `Terminals that keep running go on without a window: ${name} uses your quota${abilities.usage ? ", within your usage rules" : ""}, and the icon ` +
  `beside the clock shows them and ends them. ${ENDS_WITH_LOGOUT} ${afterLogout(name)}`;

/** Only with the terminals' service on: without it all end with the window. */
export function GlobalOnClose({
  services,
  save,
  onState,
}: {
  services: SettingsViewServices;
  save: Save;
  onState: OnState;
}) {
  const agent = useAgent(null);
  const value = useStore(services.store, (s) => s.settings?.terminal.onClose) ?? "ask";
  return (
    <Row label={LABEL} info={infoOf(agent)} at={KEY}>
      <Dropdown
        label={LABEL}
        value={value}
        options={OPTIONS}
        onChange={(v) => void withState(onState, KEY, () => save(KEY, v))}
      />
    </Row>
  );
}

export function ProjectOnClose({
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
  const agent = useAgent(projectId);
  const all = useStore(services.store, (s) => s.settings?.terminal);
  const own = useStore(project.store, (s) => s.byProject[projectId]?.shared?.onClose);
  const trusted = useTrusted(project.trust, projectId);
  if (!all?.service || own === undefined) return null;
  const global = OPTIONS.find((o) => o.value === (all.onClose ?? "ask"))!.label;
  const at = `project:${KEY}`;
  const save = createProjectAutosave(project, projectId);
  return (
    <Sub id="settings-project-terminals" title="Terminals">
      <Row
        label={LABEL}
        info={infoOf(agent)}
        hint={own === "keep" && !trusted ? UNTIL_TRUSTED : undefined}
        live
        at={at}
      >
        <OwnChoice
          label={LABEL}
          own={own}
          all={global}
          options={OPTIONS}
          onChange={(v) => void withState(onState, at, () => save(KEY, v))}
        />
      </Row>
    </Sub>
  );
}
