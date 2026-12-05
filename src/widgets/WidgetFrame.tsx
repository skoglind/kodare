// One widget's section in the Workspace panel (REQ-WS-02, -03; AC-M9-06, -07): a header with the title, its count,
// a refresh button and collapse, and a body that shows the source's state — loading, the error, the empty text, or
// the data (marked stale with its age after a failed refresh). The body is mounted only while the section is
// expanded and the panel shown, so the source runs only then (REQ-WS-05). A body that throws shows an error with
// "Retry" and "Copy diagnostics"; the other widgets and the rest of Kodare go on (error boundary, T-INV-08).
// T-INV-45 (WA-37, WA-38, WB-36; DEC-000014 `collapsed_poll`): a collapsed widget keeps its source refreshing slowly in
// the background (the sources with a `backgroundInterval`: GitHub, Jira), shows how old its count is beside it and
// dims a count that is overdue; Refresh on a collapsed widget reads once; the refresh tooltip says when the data was
// read; the states share one wording (`states.ts`).
// T-INV-52 (WB-33): a menu button (⋯) in the header — Settings for this widget, Move up / down, Remove (`headerMenu.ts`)
// — whose first line says when the data was read.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ContextMenu, type MenuItem } from "../ui/ContextMenu";
import type { WidgetMenuActions } from "./headerMenu";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import { viewOf, type Source, type SourceState } from "../state/sources";
import type { DiffOptions, SettingsLink, WidgetDefinition } from "./registry";
import { visible } from "./git/visible";
import type { ViewId } from "../state/documents";
import { SettingsButton } from "./SettingsButton";
import { ageText, LOADING_TEXT, refreshTitle, staleText, updatedText } from "./states";

export { ageText } from "./states";

export interface WidgetFrameProps {
  projectId: string;
  definition: WidgetDefinition;
  collapsed: boolean;
  /** False while the panel, tab or project is not shown: the body (and its source) rests. */
  shown: boolean;
  onCollapse(collapsed: boolean): void;
  openFile(path: string): void;
  openView?(view: ViewId): void;
  openDiff?(path: string, options?: DiffOptions): void;
  /** In a left-panel tab of its own (F14-04): the whole panel, no collapse. */
  standalone?: boolean;
  /** The part of the element ids after the project (default: the widget's id); a second frame of the same widget
   * (the Tasks tab beside the Tasks widget) needs its own. */
  domKey?: string;
  /** The header menu's actions (T-INV-52); absent or empty: no menu. */
  menu?: WidgetMenuActions;
}

const NO_STORE = { subscribe: () => () => undefined, getState: () => null };

function useSourceState<T>(source: Source<T>): SourceState<T> {
  return useSyncExternalStore(source.store.subscribe, source.store.getState);
}

/** The clock for ages, ticking every 30 s while something shows one. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

export function WidgetFrame(props: WidgetFrameProps) {
  const source = props.definition.source(props.projectId);
  // No session for the project (it is closing, or not opened yet): the title and "Loading…", nothing runs
  // (F-M9-A-03: no stand-in source that never answers).
  if (source === null) {
    const bodyId = `widget-${props.projectId}-${props.domKey ?? props.definition.id}`;
    return (
      <section className="widget" aria-labelledby={`${bodyId}-title`}>
        <header className="widget__header">
          <span id={`${bodyId}-title`} className="widget__title">
            {props.definition.title}
          </span>
        </header>
        <p className="widget__note" role="status">
          {LOADING_TEXT}
        </p>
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
  openFile,
  openView,
  openDiff,
  standalone = false,
  domKey,
  menu,
}: WidgetFrameProps & { source: Source<unknown> }) {
  const state = useSourceState(source);
  const also = definition.countAlso ?? NO_STORE;
  useSyncExternalStore(also.subscribe, also.getState);
  // A count that throws is no count: the header stays (the body's boundary shows the error, F-M9-R-07).
  let count: number | null = null;
  try {
    count =
      state.data !== null && definition.count ? definition.count(state.data, projectId) : null;
  } catch {
    count = null;
  }
  const bodyId = `widget-${projectId}-${domKey ?? definition.id}`;
  const folded = collapsed && !standalone;
  // Collapsed on screen: the header count stays true — a source with a background interval refreshes slowly
  // (DEC-000014 `collapsed_poll`, amends REQ-WS-05); the others start nothing.
  useEffect(
    () => (folded && shown ? source.show({ background: true }) : undefined),
    [source, folded, shown],
  );
  return (
    <section
      className={`widget${standalone ? " widget--standalone" : ""}`}
      aria-labelledby={`${bodyId}-title`}
    >
      <WidgetHeader
        bodyId={bodyId}
        title={definition.title}
        source={source}
        state={state}
        count={count}
        collapsed={collapsed}
        standalone={standalone}
        shown={shown}
        onCollapse={onCollapse}
        menu={menu}
        refreshAlso={definition.refreshAlso && (() => definition.refreshAlso!(projectId))}
      />
      {(standalone || !collapsed) && (
        <div id={bodyId} className="widget__body selectable">
          {shown && (
            // A widget that throws while rendering shows the error and "Retry" (AC-M9-06).
            <ErrorBoundary
              area={definition.title}
              look="line"
              reloadLabel="Retry"
              className="widget__note widget__note--error"
            >
              <div>
                <WidgetContent
                  projectId={projectId}
                  definition={definition}
                  source={source}
                  state={state}
                  openFile={openFile}
                  openView={openView}
                  openDiff={openDiff}
                />
              </div>
            </ErrorBoundary>
          )}
        </div>
      )}
    </section>
  );
}

/** The header: the title (the collapse button), the count — with its age while collapsed —, and Refresh. Its own
 * component, so the clock for the ages re-renders the header only, never the body. */
function WidgetHeader({
  bodyId,
  title,
  source,
  state,
  count,
  collapsed,
  standalone,
  shown,
  onCollapse,
  menu,
  refreshAlso,
}: {
  bodyId: string;
  title: string;
  source: Source<unknown>;
  state: SourceState<unknown>;
  count: number | null;
  collapsed: boolean;
  standalone: boolean;
  shown: boolean;
  onCollapse(collapsed: boolean): void;
  menu?: WidgetMenuActions;
  refreshAlso?(): void;
}) {
  // Refreshing data already shown (AC-M9-07): the refresh control says so, without moving the layout (F-M9-R-03).
  const refreshing = state.loading && state.data !== null;
  const folded = collapsed && !standalone;
  // The clock ticks only while a collapsed count's age is on screen; the refresh tooltip reads it when pointed at or
  // focused.
  const ages = shown && folded && count !== null && state.updatedAt !== null;
  const clock = useNow(ages);
  const [pointedAt, setPointedAt] = useState(clock);
  const now = Math.max(clock, pointedAt);
  const age = state.updatedAt !== null ? Math.max(0, now - state.updatedAt) : null;
  const countAge = ages ? collapsedAge(source, state, age) : null;
  /** Refresh: an expanded body's source fetches (or after the running fetch); a collapsed one reads once — shown
   * for that one fetch, so its count is current and the button spins meanwhile (WA-37). */
  const refresh = () => {
    source.trigger();
    if (folded) source.show()();
    refreshAlso?.();
  };
  const countBadge = count !== null && (
    <span
      className={`widget__count${countAge?.overdue ? " widget__count--old" : ""}`}
      title={countAge?.title}
    >
      {count}
    </span>
  );
  return (
    <header className="widget__header">
      {standalone ? (
        <span id={`${bodyId}-title`} className="widget__title">
          {title}
          {countBadge}
        </span>
      ) : (
        <button
          type="button"
          id={`${bodyId}-title`}
          className="widget__title"
          aria-expanded={!collapsed}
          // Only while the body is in the page: a collapsed widget renders none (WB-38).
          aria-controls={collapsed ? undefined : bodyId}
          onClick={() => onCollapse(!collapsed)}
        >
          <span className="widget__chevron" aria-hidden="true">
            {collapsed ? "▸" : "▾"}
          </span>
          {title}
          {countBadge}
        </button>
      )}
      {countAge?.text && (
        <span
          className={`widget__age${countAge.overdue ? " widget__age--old" : ""}`}
          title={countAge.title}
        >
          {countAge.text}
        </span>
      )}
      <button
        type="button"
        className={`widget__refresh${refreshing ? " widget__refresh--busy" : ""}`}
        aria-label={`Refresh ${title}`}
        aria-busy={refreshing}
        title={refreshTitle(refreshing, state.updatedAt, now)}
        onPointerEnter={() => setPointedAt(Date.now())}
        onFocus={() => setPointedAt(Date.now())}
        onClick={refresh}
      >
        ⟳
      </button>
      {menu && (
        <HeaderMenu
          title={title}
          actions={menu}
          standalone={standalone}
          updated={state.updatedAt !== null ? updatedText(Date.now() - state.updatedAt) : null}
        />
      )}
    </header>
  );
}

/** The header's ⋯ button and its menu (WB-33): this widget's settings, its place in the Workspace tab, Remove; the
 * first line says when the data was read. From the keyboard the focus comes back to the button when it closes. */
function HeaderMenu({
  title,
  actions,
  standalone,
  updated,
}: {
  title: string;
  actions: WidgetMenuActions;
  /** A widget in a tab of its own: "Hide tab" instead of "Remove from Workspace". */
  standalone: boolean;
  updated: string | null;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<{ x: number; y: number; keyboard: boolean } | null>(null);
  const items: MenuItem[] = [];
  const { openSettings, moveUp, moveDown, hide } = actions;
  const keyboard = open?.keyboard ?? false;
  if (openSettings)
    items.push({ label: "Settings for this widget", onSelect: () => openSettings(keyboard) });
  if (moveUp !== undefined)
    items.push({ label: "Move up", disabled: moveUp === null, onSelect: () => moveUp?.() });
  if (moveDown !== undefined)
    items.push({ label: "Move down", disabled: moveDown === null, onSelect: () => moveDown?.() });
  // TASK-000109 (DEC-000051): removed, not hidden — + Add widget (the tab row's ⌄ for a tab) brings it back.
  if (hide)
    items.push(
      standalone
        ? { label: "Hide tab", onSelect: hide }
        : { label: "Remove from Workspace", icon: "remove", onSelect: hide },
    );
  if (items.length === 0) return null;
  return (
    <>
      <button
        ref={button}
        type="button"
        className="widget__menu"
        aria-label={`${title} options`}
        aria-haspopup="menu"
        aria-expanded={open !== null}
        title="Options"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          // `detail` is 0 for Enter / Space (no pointer click).
          setOpen(open ? null : { x: r.left, y: r.bottom, keyboard: e.detail === 0 });
        }}
      >
        ⋯
      </button>
      {open && (
        <ContextMenu
          x={open.x}
          y={open.y}
          label={`${title} options`}
          heading={updated ? `${title} · ${updated.toLowerCase()}` : title}
          items={items}
          onClose={() => {
            setOpen(null);
            if (open.keyboard) button.current?.focus();
          }}
        />
      )}
    </>
  );
}

/** What a collapsed widget says about its count's age (WB-36, WA-37): the age beside it (from a minute on), dimmed and
 * marked once the count is overdue — older than the source's interval in use (and a half), or a refresh failed. A
 * pushed source (no `overdueAfter`: always current) shows none. */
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

function WidgetContent({
  projectId,
  definition,
  source,
  state,
  openFile,
  openView,
  openDiff,
}: {
  projectId: string;
  definition: WidgetDefinition;
  source: Source<unknown>;
  state: SourceState<unknown>;
  openFile(path: string): void;
  openView?(view: ViewId): void;
  openDiff?(path: string, options?: DiffOptions): void;
}) {
  // Shown: the source runs (and refreshes on its interval) until this unmounts.
  useEffect(() => source.show(), [source]);
  const view = viewOf(state);
  const now = useNow(view.kind === "data" && view.stale);
  // A failure the settings can fix: a button to them under the error or the stale note (T-INV-38, WA-29).
  let link: SettingsLink | null = null;
  try {
    link = state.error !== null ? (definition.failureAction?.(state.failure) ?? null) : null;
  } catch {
    link = null;
  }
  const action = link && <SettingsButton projectId={projectId} openView={openView} link={link} />;
  if (view.kind === "loading")
    return (
      <p className="widget__note" role="status">
        {LOADING_TEXT}
      </p>
    );
  if (view.kind === "error")
    return (
      <>
        <p className="widget__note widget__note--error" role="alert">
          {visible(view.message)}
        </p>
        {action}
      </>
    );
  const { Body } = definition;
  return (
    <>
      {view.stale && (
        <>
          <p className="widget__note widget__note--stale" role="status">
            {staleText(state.error ?? "", now - view.updatedAt)}
          </p>
          {action}
        </>
      )}
      {definition.isEmpty?.(view.data) ? (
        <p className="widget__note">{definition.emptyText}</p>
      ) : (
        <Body
          projectId={projectId}
          data={view.data}
          openFile={openFile}
          openView={openView}
          openDiff={openDiff}
        />
      )}
    </>
  );
}
