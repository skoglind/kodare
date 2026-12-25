import { useEffect, useSyncExternalStore } from "react";
import type { ViewId } from "../state/documents";
import { viewOf, type Source, type SourceState } from "../state/sources";
import { visible } from "../text/visible";
import { useNow } from "../ui/common/age";
import { ErrorLine, Loading } from "../ui/common/loadStates";
import { ErrorBoundary } from "../ui/ErrorBoundary";
import type { DiffOptions, SettingsLink, WidgetDefinition } from "./registry";
import { SettingsButton } from "./SettingsButton";
import { StaleNote } from "./StaleNote";
import { StateNote } from "./StateNote";

export interface WidgetOpeners {
  /** As a preview unless `keep`. */
  openFile(path: string, options?: { keep?: boolean }): void;
  /** `keep` false: as a preview, which the next one replaces. */
  openView?(view: ViewId, options?: { keep?: boolean }): void;
  openDiff?(path: string, options?: DiffOptions): void;
}

interface WidgetContentProps extends WidgetOpeners {
  projectId: string;
  definition: WidgetDefinition;
  source: Source<unknown>;
}

export function useSourceState<T>(source: Source<T>): SourceState<T> {
  return useSyncExternalStore(source.store.subscribe, source.store.getState);
}

/** What a widget shows, under its header or in a tab of its own. An error in it stays in it. */
export function WidgetContent(props: WidgetContentProps) {
  return (
    <ErrorBoundary
      area={props.definition.title}
      look="line"
      reloadLabel="Try again"
      className="widget__note widget__note--error"
    >
      <div>
        <Content {...props} />
      </div>
    </ErrorBoundary>
  );
}

function Content({
  projectId,
  definition,
  source,
  openFile,
  openView,
  openDiff,
}: WidgetContentProps) {
  const state = useSourceState(source);
  useEffect(() => source.show(), [source]);
  const view = viewOf(state);
  const now = useNow(view.kind === "data" && view.stale);
  let link: SettingsLink | null = null;
  try {
    link = state.error !== null ? (definition.failureAction?.(state.failure) ?? null) : null;
  } catch {
    link = null;
  }
  const action = link && openView && (
    <div className="widget__actions">
      <SettingsButton projectId={projectId} openView={openView} link={link} />
    </div>
  );
  if (view.kind === "loading") return <Loading className="widget__note" />;
  if (view.kind === "error")
    return (
      <>
        <ErrorLine className="widget__note">{visible(view.message)}</ErrorLine>
        {action}
      </>
    );
  const { Body } = definition;
  return (
    <>
      {view.stale && (
        <>
          <StaleNote error={state.error ?? ""} ageMs={now - view.updatedAt} />
          {action}
        </>
      )}
      {definition.isEmpty?.(view.data) ? (
        <StateNote text={definition.emptyText} />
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
