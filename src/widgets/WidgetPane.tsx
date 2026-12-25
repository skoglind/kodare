import { useRef } from "react";
import type { Source } from "../state/sources";
import { Loading } from "../ui/common/loadStates";
import { useKeptScroll } from "../ui/useKept";
import type { WidgetMenuActions } from "./headerMenu";
import type { WidgetDefinition } from "./registry";
import { useSourceState, WidgetContent, type WidgetOpeners } from "./WidgetContent";
import { WidgetMenu } from "./WidgetMenu";

interface WidgetPaneProps extends WidgetOpeners {
  projectId: string;
  definition: WidgetDefinition;
  shown: boolean;
}

/** A widget in a tab of its own: the tab has its name and its menu (`WidgetTabMenu`). */
export function WidgetPane({ projectId, definition, shown, ...openers }: WidgetPaneProps) {
  const source = definition.source(projectId);
  const body = useRef<HTMLDivElement>(null);
  useKeptScroll(projectId, `${definition.id}.scroll`, body);
  return (
    <div ref={body} className="widget-pane selectable">
      {source === null ? (
        <Loading className="widget__note" />
      ) : (
        shown && (
          <WidgetContent
            projectId={projectId}
            definition={definition}
            source={source}
            {...openers}
          />
        )
      )}
    </div>
  );
}

interface WidgetTabMenuProps {
  projectId: string;
  definition: WidgetDefinition;
  actions: WidgetMenuActions;
}

export function WidgetTabMenu({ projectId, definition, actions }: WidgetTabMenuProps) {
  const source = definition.source(projectId);
  return source === null ? (
    <WidgetMenu tab title={definition.title} actions={actions} updatedAt={null} />
  ) : (
    <SourcedMenu title={definition.title} source={source} actions={actions} />
  );
}

function SourcedMenu({
  title,
  source,
  actions,
}: {
  title: string;
  source: Source<unknown>;
  actions: WidgetMenuActions;
}) {
  const { updatedAt } = useSourceState(source);
  return <WidgetMenu tab title={title} actions={actions} updatedAt={updatedAt} />;
}
