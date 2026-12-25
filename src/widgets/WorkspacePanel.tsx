import { useMemo, useRef, type ReactNode } from "react";
import { useAgent } from "../state/agents";
import { useKeptScroll } from "../ui/useKept";
import { shownWidgets, WIDGET_INFO, widgetsOf, type WidgetDefinition } from "./registry";
import type { WidgetId } from "../ipc/types";
import { WidgetFrame } from "./WidgetFrame";
import { hasOwnTab } from "./leftTabs";
import { openersOf, useConfiguredWidgets, type WorkspaceServices } from "./WorkspaceHost";
import { AbsentWidget, useAbsentWidgets, useAddedWidgets } from "./absentWidgets";
import { showWidget, widgetMenuActions, type WidgetsChange } from "./headerMenu";
import { MenuButton } from "../ui/MenuButton";

interface WorkspacePanelProps {
  projectId: string;
  services: WorkspaceServices;
  collapsed: readonly string[];
  shown: boolean;
  onCollapse(widget: string, collapsed: boolean): void;
}

export function WorkspacePanel({
  projectId,
  services,
  collapsed,
  shown,
  onCollapse,
}: WorkspacePanelProps) {
  const list = useConfiguredWidgets(services, projectId);
  const agent = useAgent(projectId);
  const known = useMemo(() => widgetsOf(services.widgets, agent), [services.widgets, agent]);
  const chosen = shownWidgets(list, known).filter((w) => !hasOwnTab(w.id));
  const [added, addByHand] = useAddedWidgets(projectId);
  const absent = useAbsentWidgets(projectId, chosen);
  const isAway = (w: WidgetDefinition) => absent.includes(w.id) && !added.includes(w.id);
  const widgets = chosen.filter((w) => !isAway(w));
  const away = shown
    ? chosen
        .filter(isAway)
        .map((w) => <AbsentWidget key={w.id} projectId={projectId} definition={w} />)
    : null;
  const openers = openersOf(services, projectId);
  const writeWidgets = services.writeWidgets
    ? (change: WidgetsChange) => void services.writeWidgets!(projectId, change)
    : undefined;
  const addable = known.filter((w) => !hasOwnTab(w.id) && !widgets.some((x) => x.id === w.id));
  const add = writeWidgets ? (
    <AddWidget
      agent={agent.name}
      addable={addable}
      onAdd={(id) => {
        addByHand(id);
        // One that was away is in the list already.
        if (!chosen.some((w) => w.id === id)) writeWidgets((now) => showWidget(now, id));
      }}
    />
  ) : null;
  if (widgets.length === 0)
    return (
      <div className="widgets__empty">
        <p>No widgets</p>
        {add}
        {away}
      </div>
    );
  return (
    <WidgetList projectId={projectId}>
      {widgets.map((definition, k) => (
        <WidgetFrame
          key={definition.id}
          projectId={projectId}
          definition={definition}
          collapsed={collapsed.includes(definition.id)}
          shown={shown}
          onCollapse={(c) => onCollapse(definition.id, c)}
          {...openers}
          menu={widgetMenuActions({
            projectId,
            definition,
            neighbours: {
              before: widgets[k - 1]?.id ?? null,
              after: widgets[k + 1]?.id ?? null,
            },
            openers,
            writeWidgets,
          })}
        />
      ))}
      {add}
      {away}
    </WidgetList>
  );
}

function WidgetList({ projectId, children }: { projectId: string; children: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  useKeptScroll(projectId, "workspace.scroll", list);
  return (
    <div ref={list} className="widgets">
      {children}
    </div>
  );
}

function AddWidget({
  agent,
  addable,
  onAdd,
}: {
  agent: string;
  addable: readonly WidgetDefinition[];
  onAdd(id: WidgetId): void;
}) {
  if (addable.length === 0) return null;
  return (
    <MenuButton
      kind="quiet"
      className="widgets__add"
      menu="Add widget"
      items={addable.map((w) => {
        const { summary } = WIDGET_INFO[w.id];
        return {
          label: w.title,
          detail: typeof summary === "string" ? summary : summary(agent),
          onSelect: () => onAdd(w.id),
        };
      })}
    >
      + Add widget
    </MenuButton>
  );
}
