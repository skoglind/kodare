import { useMemo, useRef } from "react";
import { applyEditorConfig } from "../../state/whitespace";
import { baselineOf, type Doc } from "../../state/documents";
import type { EditorCommands } from "./CodeView";
import {
  detectIndentation,
  TAB_WIDTH_DEFAULT,
  withEditorConfig,
  type Indentation,
} from "./indentation";
import { languageOf } from "../../state/languages";
import type { DocumentsServices } from "./DocumentsHost";
import { useEditorConfig } from "./useEditorConfig";

/** indentation.ts looks at no more. */
const INDENT_SAMPLE = 64 * 1024;

export function useIndentation(
  projectId: string,
  doc: Doc,
  text: string,
  services: DocumentsServices,
) {
  const baseline = baselineOf(doc);
  const editorConfig = useEditorConfig(
    services.editorConfig,
    projectId,
    doc.kind === "file" ? doc.path : null,
    doc.root,
    baseline ? `${baseline.mtimeNs}:${baseline.size}` : "",
  );
  const shownTabWidth = editorConfig?.tabWidth ?? TAB_WIDTH_DEFAULT;
  const sample = text.length > INDENT_SAMPLE ? text.slice(0, INDENT_SAMPLE) : text;
  const indentation: Indentation = useMemo(
    () =>
      withEditorConfig(
        detectIndentation(sample, doc.title, languageOf(doc.title, sample), shownTabWidth),
        editorConfig,
        shownTabWidth,
      ),
    [sample, doc.title, shownTabWidth, editorConfig],
  );
  const editorCommands = useRef<EditorCommands | null>(null);
  const format = async () => {
    const read = services.editorConfig;
    if (!read || doc.path === null) return;
    let config = editorConfig;
    try {
      config = await read(projectId, doc.path, doc.root);
    } catch {
      // The rules shown are used.
    }
    const changed = editorCommands.current?.transform((t) => applyEditorConfig(t, config));
    if (changed === false) services.notify(`${doc.title} already follows .editorconfig`);
  };
  return { indentation, editorConfig, shownTabWidth, editorCommands, format };
}
