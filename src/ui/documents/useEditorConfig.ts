// The project's `.editorconfig` rules for a file tab (T-INV-77, D-285): read when the tab shows the file and again
// after each save or reload (its `version`), so the indentation, the Format button and the charset check follow it.
// Saving reads the rules itself (documentsStore), so a save never waits on this.
import { useEffect, useState } from "react";
import type { EditorConfig, RootKind } from "../../ipc/types";
import type { DocumentsServices } from "./DocumentsHost";

export function useEditorConfig(
  read: DocumentsServices["editorConfig"],
  projectId: string,
  path: string | null,
  root: RootKind,
  version: string,
): EditorConfig | null {
  const [found, setFound] = useState<{ file: string; config: EditorConfig | null } | null>(null);
  const file = path === null || !read ? null : `${root}:${path}`;
  useEffect(() => {
    if (file === null || path === null || !read) return;
    let live = true;
    read(projectId, path, root).then(
      (config) => live && setFound({ file, config }),
      // Not readable (the file left the project meanwhile): no rules.
      () => live && setFound({ file, config: null }),
    );
    return () => {
      live = false;
    };
    // `version`: read again after a save or a reload, the previous rules shown meanwhile.
  }, [projectId, file, version]); // eslint-disable-line react-hooks/exhaustive-deps
  return found !== null && found.file === file ? found.config : null;
}
