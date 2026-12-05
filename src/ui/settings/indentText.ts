// The indentation setting's words on both Settings tabs (TASK-000103): Global › Editor and documents and
// Project › Editor name the values and explain the order the same way.
import type { IndentWith } from "../../ipc/types";

/** How each `documents.indentWith` value is named. */
export const INDENT_WITH_LABELS: Record<IndentWith, string> = {
  auto: "Automatic",
  tabs: "Tabs",
  spaces: "Spaces",
};

export const INDENT_WITH_VALUES: readonly IndentWith[] = ["auto", "tabs", "spaces"];

/** The order Tab and Enter follow (DEC-000049), behind the "?". */
export const INDENT_ORDER =
  "Tab and Enter in Edit indent as the project's .editorconfig says, else as the file already does; this setting " +
  "decides for new files and files with too few indented lines. Automatic: the usual indentation of the file's " +
  "language.";
