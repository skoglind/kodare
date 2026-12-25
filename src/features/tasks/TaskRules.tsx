// The rules themselves are the backend's (crates/kodare-core/src/tasks/rules.rs). A project's own
// value that lets Claude do more than the global one counts only while the project is trusted; its
// row says so.
import { useStore } from "zustand";
import { useAgent } from "../../state/agents";
import { Dropdown, type DropdownOption } from "../../ui/common/Dropdown";
import {
  createProjectAutosave,
  Row,
  Sub,
  withState,
  type OnState,
  type Save,
} from "../../ui/settings/fields";
import { OwnChoice, UNTIL_TRUSTED } from "../../ui/settings/OwnChoice";
import type { ProjectSettingsServices } from "../../ui/settings/ProjectSettings";
import type { SettingsViewServices } from "../../ui/settings/services";
import { useTrusted } from "../../ui/useTrusted";

const MAX = 20;

const who = (agent: string): DropdownOption<string>[] => [
  { value: "claude", label: `You and ${agent}` },
  { value: "user", label: "Only you" },
];
const COUNTS = Array.from({ length: MAX }, (_, i) => String(i + 1));

const PER_AGENT =
  "The main session and each parallel agent have this limit for themselves: with 3 per agent and 5 at work, up to 15 tasks at the same time. How many agents may run is Max agents, in the usage rules.";

const RULES = [
  {
    rule: "inProgressPerAgent",
    key: "tasks.inProgressPerAgent",
    label: "Tasks in progress per agent",
    info: PER_AGENT,
    options: () => COUNTS.map((n): DropdownOption<string> => ({ value: n, label: n })),
  },
  {
    rule: "inReviewBy",
    key: "tasks.inReviewBy",
    label: "Who may change tasks in review",
    info: undefined,
    options: who,
  },
  {
    rule: "reorderBy",
    key: "tasks.reorderBy",
    label: "Who may reorder the backlog",
    info: undefined,
    options: who,
  },
] as const;

type Rule = (typeof RULES)[number]["rule"];

const toSetting = (rule: Rule, value: string) =>
  rule === "inProgressPerAgent" ? Number(value) : value;

/** `own` lets Claude do more than `all`. */
const wider = (own: number | string, all: number | string) =>
  typeof own === "number" ? own > Number(all) : own === "claude" && all === "user";

const infoOf = (agent: string) =>
  `kodare-task refuses ${agent} the rest and says why. A guide, not a lock: the command runs as you.`;

export function GlobalTaskRules({
  services,
  save,
  onState,
}: {
  services: SettingsViewServices;
  save: Save;
  onState: OnState;
}) {
  const agent = useAgent(null).name;
  const all = useStore(services.store, (s) => s.settings?.tasks);
  if (!all) return null;
  return (
    <Sub id="settings-tasks" title="Tasks" info={infoOf(agent)}>
      {RULES.map(({ rule, key, label, info, options }) => (
        <Row key={key} label={label} info={info} at={key}>
          <Dropdown
            label={label}
            value={String(all[rule])}
            options={options(agent)}
            onChange={(v) => void withState(onState, key, () => save(key, toSetting(rule, v)))}
          />
        </Row>
      ))}
    </Sub>
  );
}

export function ProjectTaskRules({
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
  const agent = useAgent(projectId).name;
  const all = useStore(services.store, (s) => s.settings?.tasks);
  const own = useStore(project.store, (s) => s.byProject[projectId]?.shared?.tasks);
  const trusted = useTrusted(project.trust, projectId);
  if (!all || !own) return null;
  const save = createProjectAutosave(project, projectId);
  return (
    <Sub id="settings-project-tasks" title="Tasks" info={infoOf(agent)}>
      {RULES.map(({ rule, key, label, info, options }) => {
        const value = own[rule];
        const global = options(agent).find((o) => o.value === String(all[rule]))?.label ?? "";
        const at = `project:${key}`;
        return (
          <Row
            key={key}
            label={label}
            info={info}
            hint={value !== null && !trusted && wider(value, all[rule]) ? UNTIL_TRUSTED : undefined}
            live
            at={at}
          >
            <OwnChoice
              label={label}
              own={value === null ? null : String(value)}
              all={global}
              options={options(agent)}
              onChange={(v) =>
                void withState(onState, at, () => save(key, v === null ? null : toSetting(rule, v)))
              }
            />
          </Row>
        );
      })}
    </Sub>
  );
}
