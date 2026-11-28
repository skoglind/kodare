// One widget's section in the Workspace panel (REQ-WS-02, -03; AC-M9-06, -07): a header with the title, its count,
// a refresh button and collapse, and a body that shows the source's state — loading, the error, the empty text, or
// the data (marked stale with its age after a failed refresh). The body is mounted only while the section is
// expanded and the panel shown, so the source runs only then (REQ-WS-05). A body that throws shows an error with
// "Retry"; the other widgets and the rest of Kodare go on (error boundary).
import { Component, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { viewOf, type Source, type SourceState } from "../state/sources";
import type { WidgetDefinition } from "./registry";
import { visible } from "./git/visible";
import type { ViewId } from "../state/documents";

export interface WidgetFrameProps {
  projectId: string;
  definition: WidgetDefinition;
  collapsed: boolean;
  /** False while the panel, tab or project is not shown: the body (and its source) rests. */
  shown: boolean;
  onCollapse(collapsed: boolean): void;
  openFile(path: string): void;
  openView?(view: ViewId): void;
  openDiff?(path: string): void;
  /** In a left-panel tab of its own (F14-04): the whole panel, no collapse. */
  standalone?: boolean;
}

function useSourceState<T>(source: Source<T>): SourceState<T> {
  return useSyncExternalStore(source.store.subscribe, source.store.getState);
}

/** "just now", "3 min ago", "2 h ago", "4 days ago". */
export function ageText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}

/** The clock for ages, ticking every 30 s while something shows one. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

export function WidgetFrame({
  projectId,
  definition,
  collapsed,
  shown,
  onCollapse,
  openFile,
  openView,
  openDiff,
  standalone = false,
}: WidgetFrameProps) {
  const source = definition.source(projectId);
  const state = useSourceState(source);
  // A count that throws is no count: the header stays (the body's boundary shows the error, F-M9-R-07).
  let count: number | null = null;
  try {
    count =
      state.data !== null && definition.count ? definition.count(state.data, projectId) : null;
  } catch {
    count = null;
  }
  // Refreshing data already shown (AC-M9-07): the refresh control says so, without moving the layout (F-M9-R-03).
  const refreshing = state.loading && state.data !== null;
  const bodyId = `widget-${projectId}-${definition.id}`;
  return (
    <section
      className={`widget${standalone ? " widget--standalone" : ""}`}
      aria-labelledby={`${bodyId}-title`}
    >
      <header className="widget__header">
        {standalone ? (
          <span id={`${bodyId}-title`} className="widget__title">
            {definition.title}
            {count !== null && <span className="widget__count">{count}</span>}
          </span>
        ) : (
          <button
            type="button"
            id={`${bodyId}-title`}
            className="widget__title"
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            onClick={() => onCollapse(!collapsed)}
          >
            <span className="widget__chevron" aria-hidden="true">
              {collapsed ? "▸" : "▾"}
            </span>
            {definition.title}
            {count !== null && <span className="widget__count">{count}</span>}
          </button>
        )}
        <button
          type="button"
          className={`widget__refresh${refreshing ? " widget__refresh--busy" : ""}`}
          aria-label={`Refresh ${definition.title}`}
          aria-busy={refreshing}
          title={refreshing ? "Refreshing…" : "Refresh"}
          onClick={() => source.trigger()}
        >
          ⟳
        </button>
      </header>
      {(standalone || !collapsed) && (
        <div id={bodyId} className="widget__body">
          {shown && (
            <WidgetBoundary title={definition.title}>
              <WidgetContent
                projectId={projectId}
                definition={definition}
                state={state}
                openFile={openFile}
                openView={openView}
                openDiff={openDiff}
              />
            </WidgetBoundary>
          )}
        </div>
      )}
    </section>
  );
}

function WidgetContent({
  projectId,
  definition,
  state,
  openFile,
  openView,
  openDiff,
}: {
  projectId: string;
  definition: WidgetDefinition;
  state: SourceState<unknown>;
  openFile(path: string): void;
  openView?(view: ViewId): void;
  openDiff?(path: string): void;
}) {
  const source = definition.source(projectId);
  // Shown: the source runs (and refreshes on its interval) until this unmounts.
  useEffect(() => source.show(), [source]);
  const view = viewOf(state);
  const now = useNow(view.kind === "data" && view.stale);
  if (view.kind === "loading")
    return (
      <p className="widget__note" role="status">
        Loading…
      </p>
    );
  if (view.kind === "error")
    return (
      <p className="widget__note widget__note--error" role="alert">
        {visible(view.message)}
      </p>
    );
  const { Body } = definition;
  return (
    <>
      {view.stale && (
        <p className="widget__note widget__note--stale" role="status">
          Could not refresh ({state.error}); showing data from {ageText(now - view.updatedAt)}.
        </p>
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

interface BoundaryState {
  error: string | null;
  attempt: number;
}

/** A widget that throws while rendering shows the error and "Retry" (AC-M9-06). */
class WidgetBoundary extends Component<{ title: string; children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null, attempt: 0 };

  static getDerivedStateFromError(e: unknown): Partial<BoundaryState> {
    return { error: e instanceof Error ? e.message : String(e) };
  }

  render() {
    if (this.state.error !== null)
      return (
        <div className="widget__note widget__note--error" role="alert">
          {this.props.title} stopped working: {this.state.error}{" "}
          <button
            type="button"
            onClick={() => this.setState((s) => ({ error: null, attempt: s.attempt + 1 }))}
          >
            Retry
          </button>
        </div>
      );
    return <div key={this.state.attempt}>{this.props.children}</div>;
  }
}
