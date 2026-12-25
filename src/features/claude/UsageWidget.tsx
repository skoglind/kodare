import { useStore } from "zustand";
import type { AgentId, UsageData } from "../../ipc/types";
import { agentOf, useAgent, wordsOf } from "../../state/agents";
import type { GlobalSettingsStore } from "../../state/settingsStore";
import type { Source } from "../../state/sources";
import { useNow } from "../../ui/common/age";
import { UNTIL_TRUSTED } from "../../ui/settings/OwnChoice";
import type { ProjectSettingsServices } from "../../ui/settings/ProjectSettings";
import { LimitResets } from "../../ui/LimitResets";
import { UsageQuotas } from "../../ui/UsageQuotas";
import { useTrusted } from "../../ui/useTrusted";
import { MAX_AGENTS_OPTIONS, maxAgentsOf, maxAgentsText, moreAgents } from "./maxAgents";
import { OwnRow } from "./OwnRow";
import {
  defineWidget,
  WIDGET_INFO,
  type SettingsLink,
  type WidgetBodyProps,
  type WidgetDefinition,
} from "../../widgets/registry";
import { SettingsButton } from "../../widgets/SettingsButton";
import { UsageControlBlock, type UsageControlActions } from "./UsageControlBlock";

const SET_UP: SettingsLink = {
  label: "Set up…",
  tab: "global",
  section: "settings-usage",
};

interface UsageWidgetDeps {
  usageOf(agent: AgentId): Source<UsageData> | null;
  control: UsageControlActions;
  global: GlobalSettingsStore;
  project: Pick<ProjectSettingsServices, "store" | "write" | "trust">;
}

function MaxAgentsHere({ projectId, deps }: { projectId: string; deps: UsageWidgetDeps }) {
  const all = useStore(deps.global, (s) => s.settings?.claude.maxAgents);
  const shared = useStore(deps.project.store, (s) => s.byProject[projectId]?.shared ?? null);
  const trusted = useTrusted(deps.project.trust, projectId);
  if (all === undefined || shared === null) return null;
  const own = shared.maxAgents;
  return (
    <OwnRow
      projectId={projectId}
      project={deps.project}
      setting="claude.maxAgents"
      label="Max agents"
      own={own}
      all={maxAgentsText(all)}
      options={MAX_AGENTS_OPTIONS}
      valueOf={maxAgentsOf}
      note={own !== null && !trusted && moreAgents(own, all) ? UNTIL_TRUSTED : null}
    />
  );
}

export function usageWidget(deps: UsageWidgetDeps): WidgetDefinition {
  function UsageBody({
    projectId,
    data: { snapshot, resets },
    openView,
  }: WidgetBodyProps<UsageData>) {
    const now = useNow(true);
    const agent = useAgent(projectId);
    return (
      <div className="usage">
        {snapshot && (snapshot.fiveHour || snapshot.sevenDay) ? (
          <UsageQuotas snapshot={snapshot} now={now} />
        ) : (
          <div className="usage__row">
            <span className="usage__muted">No figures yet</span>
            {wordsOf(agent).ownSettings && (
              <SettingsButton projectId={projectId} openView={openView} link={SET_UP} />
            )}
          </div>
        )}
        <LimitResets resets={resets} now={now} />
        <UsageControlBlock projectId={projectId} control={deps.control} now={now} />
        <MaxAgentsHere projectId={projectId} deps={deps} />
      </div>
    );
  }

  const definition: WidgetDefinition<UsageData> = {
    id: "usage",
    title: WIDGET_INFO.usage.title,
    source: (projectId) => deps.usageOf(agentOf(projectId).id),
    emptyText: "",
    menu: ({ openView }) =>
      openView ? [{ label: "Usage rules", onSelect: () => openView("usage-rules") }] : [],
    Body: UsageBody,
    of: ({ abilities }) => (abilities.usage ? definition : null),
  };
  return defineWidget<UsageData>(definition);
}
