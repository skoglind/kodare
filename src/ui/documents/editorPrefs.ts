// The editor's choices beside the font (T-INV-61): `documents.tabWidth`, `documents.indentWith` (TASK-000103) and
// `documents.inlineBlame` (T-INV-35, WA-08) from the global settings, with each open project's own indentation over
// them (set by bootstrap.ts as the settings are read), and which files wrap their lines unless the tab says otherwise
// (DOC-04, D-197).
import { createContext } from "react";
import { createStore } from "zustand/vanilla";
import type { IndentWith, SharedConfig } from "../../ipc/types";
import { isLog } from "./ansi";
import { languageOf } from "./languages";

/** `documents.tabWidth`'s default and range (here, not in indentation.ts, so the start-up chunk needs no CodeMirror;
 * T-INV-71). */
export const TAB_WIDTH_DEFAULT = 4;
export const TAB_WIDTH_MIN = 1;
export const TAB_WIDTH_MAX = 16;

/** The indentation a project sets itself (TASK-000103): null or absent keeps the global value. */
export interface ProjectIndent {
  indentWith?: IndentWith | null;
  tabWidth?: number | null;
}

export interface EditorPrefs {
  /** The global `documents.tabWidth`. */
  tabWidth: number;
  /** The global `documents.indentWith` (TASK-000103). */
  indentWith: IndentWith;
  /** Each open project's own indentation (its `.kodare/config.json` or `settings.json`), by project id. */
  projects: Readonly<Record<string, ProjectIndent>>;
  inlineBlame: boolean;
  /** `documents.scrollPastEnd` (TASK-000097): View and Edit scroll on past the last line. */
  scrollPastEnd: boolean;
  /** `documents.minimap` (TASK-000096): the Documents window's editors show a minimap. */
  minimap: boolean;
}

export const editorPrefsStore = createStore<EditorPrefs>(() => ({
  tabWidth: TAB_WIDTH_DEFAULT,
  indentWith: "auto",
  projects: {},
  inlineBlame: true,
  scrollPastEnd: true,
  minimap: true,
}));

/** Where a Documents panel is shown (TASK-000090): the main window's panel or the Documents window. The minimap
 * (TASK-000096) is the Documents window's only. */
export const DocumentsPlace = createContext<"panel" | "window">("panel");

/** The tab width a project's documents use: its own, else the global one (TASK-000103). */
export const tabWidthOf = (s: EditorPrefs, projectId: string): number =>
  s.projects[projectId]?.tabWidth ?? s.tabWidth;

/** What a project's documents indent with where the file does not tell, and whose choice it is: `project` (its own
 * setting), `global` (the global setting) — `auto` either way means the language's usual indentation. As one string
 * (`"project:tabs"`), so a store selector returns a stable value. */
export function indentChoiceOf(
  s: EditorPrefs,
  projectId: string,
): `${"project" | "global"}:${IndentWith}` {
  const own = s.projects[projectId]?.indentWith;
  return own ? `project:${own}` : `global:${s.indentWith}`;
}

/** A project's own indentation as its settings say (`SharedConfig.documents`); an older backend sends none. */
export const projectIndentOf = (shared: SharedConfig | null | undefined): ProjectIndent => ({
  indentWith: shared?.documents?.indentWith ?? null,
  tabWidth: shared?.documents?.tabWidth ?? null,
});

/** Sets project `id`'s own indentation (null: forgotten, the project closed); unchanged values change nothing. */
export function setProjectIndent(id: string, indent: ProjectIndent | null): void {
  const now = editorPrefsStore.getState().projects;
  const before = now[id];
  if (indent === null) {
    if (!before) return;
    const { [id]: _gone, ...rest } = now;
    editorPrefsStore.setState({ projects: rest });
    return;
  }
  if (
    before &&
    (before.indentWith ?? null) === (indent.indentWith ?? null) &&
    (before.tabWidth ?? null) === (indent.tabWidth ?? null)
  )
    return;
  editorPrefsStore.setState({ projects: { ...now, [id]: indent } });
}

/** Markdown, plain text and logs wrap; code does not (D-197). */
export const wrapsByDefault = (name: string, text = ""): boolean =>
  isLog(name) || ["markdown", null].includes(languageOf(name, text));
