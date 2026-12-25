import { useEffect } from "react";
import { useStore } from "zustand";
import { visible } from "../text/visible";
import { DocumentsPanel } from "../ui/documents/DocumentsPanel";
import { matchShortcut, shortcutStore } from "../state/shortcuts";
import type { DocumentsWindowApp as App } from "./bootstrapDocumentsWindow";
import { shownProject } from "./windowState";
import { NothingToShow, WindowHead, WindowMessage } from "../windows/WindowParts";

interface DocumentsWindowAppProps {
  app: App;
}

export function DocumentsWindowApp({ app }: DocumentsWindowAppProps) {
  const win = app.window;
  const link = useStore(win, (s) => s.link);
  const project = useStore(win, shownProject);
  const asking = useStore(win, (s) => s.asking);
  const alwaysOnTop = useStore(win, (s) => s.alwaysOnTop);
  const bindings = useStore(shortcutStore, (s) => s.bindings);

  useEffect(() => {
    document.title = project ? `Documents — ${project.name} — Kodare` : "Documents — Kodare";
  }, [project]);

  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented || matchShortcut(e, bindings) !== "newDocument") return;
      const id = shownProject(win.getState())?.id;
      if (id === undefined) return;
      e.preventDefault();
      app.storeFor(id).getState().newUntitled();
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, [app, win, bindings]);

  let body;
  if (link.kind !== "live" || project === null)
    body = <NothingToShow link={link} className="board__note" />;
  else
    body = (
      <DocumentsPanel
        key={project.id}
        projectId={project.id}
        store={app.storeFor(project.id)}
        services={app.services}
        place="window"
      />
    );

  return (
    <div className="inbox documents-window">
      <WindowHead
        title="Documents"
        alwaysOnTop={{ on: alwaysOnTop, set: (on) => win.getState().setAlwaysOnTop(on) }}
      >
        {project && (
          <span
            className="inbox__waiting"
            title={visible(project.root)}
            data-testid="documents-window-project"
          >
            {visible(project.name)}
          </span>
        )}
      </WindowHead>
      <WindowMessage
        win={win}
        lasting={
          asking !== null ? "Save or discard the unsaved documents to close the window." : null
        }
      />
      <main className="documents-window__body">
        <div className="documents-window__docs">{body}</div>
      </main>
    </div>
  );
}
