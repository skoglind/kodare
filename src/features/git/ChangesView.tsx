// All uncommitted changes. A file's change is read again when its stamp is another one.
import { useEffect, useRef } from "react";
import type { ChangedFile, GitChanges } from "../../ipc/types";
import { viewOf, type Source } from "../../state/sources";
import { visible } from "../../text/visible";
import { ErrorLine, Loading } from "../../ui/common/loadStates";
import { ChangedFiles } from "../../ui/documents/ChangedFiles";
import { DiffView, type DiffServices } from "../../ui/documents/DiffView";
import { useViewFocus } from "../../ui/documents/viewFocus";
import { useOnScreen } from "../../ui/useOnScreen";
import { useSourceState } from "../../widgets/WidgetContent";
import { GIT_MISSING_TEXT, NOT_REPOSITORY_TEXT } from "../../widgets/states";
import { changeOf } from "./changes";
import { fileLinks, OPEN_ALL_FILES } from "./CommitView";

interface ChangesViewProps {
  projectId: string;
  tabKey: string;
  /** Null: not here (the project closes). */
  source: Source<GitChanges> | null;
  services: DiffServices;
  /** `line` is of the version on disk; null: a preview. */
  openFile(path: string, line: number | null): void;
  openHistory?(path: string): void;
}

export function ChangesView(props: ChangesViewProps) {
  return props.source && <Changes {...props} source={props.source} />;
}

const isDeleted = (f: ChangedFile) => f.code.includes("D");

function Changes({
  projectId,
  tabKey,
  source,
  services,
  openFile,
  openHistory,
}: ChangesViewProps & { source: Source<GitChanges> }) {
  const root = useRef<HTMLDivElement>(null);
  const onScreen = useOnScreen(root);
  useEffect(() => (onScreen ? source.show() : undefined), [source, onScreen]);
  const view = viewOf(useSourceState(source));
  useViewFocus(view.kind === "loading" ? null : "changes");

  const body = () => {
    if (view.kind === "loading") return <Loading className="documents__note" />;
    if (view.kind === "error")
      return (
        <ErrorLine className="documents__note">
          Could not read the changes: {visible(view.message)}
        </ErrorLine>
      );
    const changes = view.data;
    if (changes.kind === "notRepository")
      return <p className="documents__note">{NOT_REPOSITORY_TEXT}</p>;
    if (changes.kind === "gitMissing") return <p className="documents__note">{GIT_MISSING_TEXT}</p>;
    const { files } = changes;
    const count = files.length + changes.more;
    if (count === 0 && !changes.untrackedSkipped)
      return <p className="documents__note">No uncommitted changes</p>;
    return (
      <ChangedFiles
        title={count === 1 ? "1 uncommitted file" : `${count} uncommitted files`}
        notes={changes.untrackedSkipped && <p className="documents__note">New files not counted</p>}
        openUpTo={OPEN_ALL_FILES}
        files={files.map((f) => {
          const shown = visible(f.display);
          const { path } = f;
          const { code, what, state } = changeOf(f);
          const openable = path !== null && !isDeleted(f);
          return {
            key: f.display,
            code,
            what,
            name: f.from !== null ? `${visible(f.from)} → ${shown}` : shown,
            meta: <span className="pr__meta">{path === null ? "outside the project" : state}</span>,
            links: fileLinks(path, shown, openable, openFile, openHistory),
            change: () =>
              path === null ? (
                <p className="documents__note">Only shown for files in the project</p>
              ) : (
                <DiffView
                  inPage
                  projectId={projectId}
                  tabKey={`${tabKey}\n${path}`}
                  path={path}
                  version={f.stamp}
                  dirty={false}
                  {...services}
                  onOpenLine={openable ? (line) => openFile(path, line) : undefined}
                />
              ),
          };
        })}
        end={changes.more > 0 && <li className="pr__meta">{changes.more} more not listed</li>}
      />
    );
  };
  return (
    <div ref={root} className="pr commit-doc" data-view-place="page">
      {body()}
    </div>
  );
}
