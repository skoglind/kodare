import { useEffect } from "react";
import type { Source, SourceState } from "../state/sources";
import { visible } from "../text/visible";
import { ageText, useNow } from "../ui/common/age";
import { Loading } from "../ui/common/loadStates";
import { Twisty } from "../ui/common/Twisty";
import type { WidgetMenuActions } from "./headerMenu";
import type { WidgetDefinition } from "./registry";
import { updatedText } from "./states";
import { useSourceState, WidgetContent, type WidgetOpeners } from "./WidgetContent";
import { WidgetMenu } from "./WidgetMenu";

interface WidgetFrameProps extends WidgetOpeners {
  projectId: string;
  definition: WidgetDefinition;
  collapsed: boolean;
  shown: boolean;
  onCollapse(collapsed: boolean): void;
  menu?: WidgetMenuActions;
}

export function WidgetFrame(props: WidgetFrameProps) {
  const source = props.definition.source(props.projectId);
  if (source === null) {
    const titleId = `widget-${props.projectId}-${props.definition.id}-title`;
    return (
      <section className="widget" aria-labelledby={titleId}>
        <header className="widget__header">
          <span id={titleId} className="widget__title">
            {props.definition.title}
          </span>
        </header>
        <Loading className="widget__note" />
      </section>
    );
  }
  return <SourcedFrame {...props} source={source} />;
}

function SourcedFrame({
  projectId,
  definition,
  source,
  collapsed,
  shown,
  onCollapse,
  menu,
  ...openers
}: WidgetFrameProps & { source: Source<unknown> }) {
  const state = useSourceState(source);
  // The body's error boundary shows the error; the header stays.
  let count: number | null = null;
  try {
    count =
      state.data !== null && definition.count ? definition.count(state.data, projectId) : null;
  } catch {
    count = null;
  }
  const bodyId = `widget-${projectId}-${definition.id}`;
  // Collapsed on screen, a source with a background interval refreshes slowly, so the count stays
  // true.
  useEffect(
    () => (collapsed && shown ? source.show({ background: true }) : undefined),
    [source, collapsed, shown],
  );
  return (
    <section className="widget" aria-labelledby={`${bodyId}-title`}>
      <WidgetHeader
        bodyId={bodyId}
        title={definition.title}
        source={source}
        state={state}
        count={count}
        counted={definition.counted}
        collapsed={collapsed}
        shown={shown}
        onCollapse={onCollapse}
        menu={menu}
      />
      {!collapsed && (
        <div id={bodyId} className="widget__body selectable">
          {shown && (
            <WidgetContent
              projectId={projectId}
              definition={definition}
              source={source}
              {...openers}
            />
          )}
        </div>
      )}
    </section>
  );
}

/** Its own component, so the clock for the ages never re-renders the body. */
function WidgetHeader({
  bodyId,
  title,
  source,
  state,
  count,
  counted,
  collapsed,
  shown,
  onCollapse,
  menu,
}: {
  bodyId: string;
  title: string;
  source: Source<unknown>;
  state: SourceState<unknown>;
  count: number | null;
  counted: string | undefined;
  collapsed: boolean;
  shown: boolean;
  onCollapse(collapsed: boolean): void;
  menu?: WidgetMenuActions;
}) {
  const ages = shown && collapsed && count !== null && state.updatedAt !== null;
  const now = useNow(ages);
  const age = state.updatedAt !== null ? Math.max(0, now - state.updatedAt) : null;
  const countAge = ages ? collapsedAge(source, state, age) : null;
  const countBadge = !!count && (
    <>
      <span
        className={`widget__count${countAge?.overdue ? " widget__count--old" : ""}`}
        title={countAge?.title}
      >
        {count}
      </span>
      {counted && <span className="visually-hidden">{counted}</span>}
    </>
  );
  return (
    <header className="widget__header">
      <button
        type="button"
        id={`${bodyId}-title`}
        className="widget__title"
        aria-expanded={!collapsed}
        // A collapsed widget renders no body.
        aria-controls={collapsed ? undefined : bodyId}
        onClick={() => onCollapse(!collapsed)}
      >
        <Twisty open={!collapsed} />
        {title}
        {countBadge}
      </button>
      {countAge?.text && (
        <span
          className={`widget__age${countAge.overdue ? " widget__age--old" : ""}`}
          title={countAge.title}
        >
          {countAge.text}
        </span>
      )}
      {menu && <WidgetMenu title={title} actions={menu} updatedAt={state.updatedAt} />}
    </header>
  );
}

/**
 * Overdue: older than one and a half of the source's interval in use, or a refresh failed. A pushed
 * source has no `overdueAfter`.
 */
function collapsedAge(
  source: Source<unknown>,
  state: SourceState<unknown>,
  age: number | null,
): { text: string | null; title: string; overdue: boolean } | null {
  if (age === null || !source.overdueAfter) return null;
  const every = source.overdueAfter();
  const overdue = state.error !== null || (every !== null && age > every * 1.5);
  const title = state.error
    ? `${updatedText(age)}; the last refresh failed: ${visible(state.error)}`
    : updatedText(age);
  return { text: age >= 60_000 || overdue ? ageText(age) : null, title, overdue };
}
