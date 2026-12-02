// The editor's choices beside the font (T-INV-61): `documents.tabWidth` and `documents.inlineBlame` (T-INV-35, WA-08)
// from the global settings (set by bootstrap.ts as the settings are read) and which files wrap their lines unless the
// tab says otherwise (DOC-04, D-197).
import { createStore } from "zustand/vanilla";
import { isLog } from "./ansi";
import { languageOf } from "./languages";

/** `documents.tabWidth`'s default and range (here, not in indentation.ts, so the start-up chunk needs no CodeMirror;
 * T-INV-71). */
export const TAB_WIDTH_DEFAULT = 4;
export const TAB_WIDTH_MIN = 1;
export const TAB_WIDTH_MAX = 16;

export const editorPrefsStore = createStore<{ tabWidth: number; inlineBlame: boolean }>(() => ({
  tabWidth: TAB_WIDTH_DEFAULT,
  inlineBlame: true,
}));

/** Markdown, plain text and logs wrap; code does not (D-197). */
export const wrapsByDefault = (name: string, text = ""): boolean =>
  isLog(name) || ["markdown", null].includes(languageOf(name, text));
