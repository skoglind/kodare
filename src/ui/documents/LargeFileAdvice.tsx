// What to use for a file Documents does not show whole (TASK-000098, DEC-000049): text over 50 MiB opens by its
// first 5 MiB (D-277), images and PDFs over 50 MiB not at all. Kodare opens nothing larger; its notices name a better
// tool instead — a pager in a terminal for text, an image or PDF viewer from the file manager — and offer the ways
// there: the pager command to copy, the file's folder in the Personal terminal (the main window only; the backend's
// `terminal_cd` quotes the folder and types only into an idle shell), the file manager. Nothing runs the command: the
// user pastes it. Why there is no windowed viewer: `.kodare/workspace/project/large-files-investigation.md`.
import { toIpcError } from "../../ipc/errors";
import * as D from "../../state/documents";
import type { DocumentsServices } from "./DocumentsHost";

/** The kind of program a file too large for Documents is better read with. */
export type LargeFileTool = "pager" | "image" | "pdf";

/** The program for `name` when Documents does not show it at all (images and PDFs over 50 MiB; text otherwise). */
export const toolFor = (name: string): LargeFileTool =>
  D.isPdf(name) ? "pdf" : D.isImageName(name) ? "image" : "pager";

/** A character the POSIX quoting below does not cover in every shell: a C0/C1 control, DEL, a backslash (fish). */
const unquotable = (c: string) => {
  const n = c.codePointAt(0)!;
  return n < 0x20 || (n >= 0x7f && n <= 0x9f) || c === "\\";
};

/**
 * The pager command for file `name`, run in its folder: `less -- '<name>'`, POSIX-quoted (`'` as `'\''`; `--` so a
 * name starting with `-` is no option) the way `terminal_cd` quotes its `cd`. Null for a name with a control
 * character or a backslash: then no command is shown or copied.
 */
export function pagerCommand(name: string): string | null {
  if ([...name].some(unquotable)) return null;
  return `less -- '${name.replaceAll("'", "'\\''")}'`;
}

/** The sentence naming the better tool for `name`; `rest`: only its head is shown, so the rest is what is missing. */
export function adviceText(tool: LargeFileTool, name: string, rest: boolean): string {
  if (tool === "image") return "Open it in an image viewer from the file manager.";
  if (tool === "pdf") return "Open it in a PDF viewer from the file manager.";
  const command = pagerCommand(name);
  const pager = command !== null ? `(${command} in its folder)` : "(such as less)";
  return `To read ${rest ? "all of it" : "it"}, use a pager in a terminal ${pager} or another program from the file manager.`;
}

/**
 * The ways to the better tool, as notice buttons: for text, "Copy command" and "Open folder in terminal" (a project
 * file in the main window: `openInTerminal` is not offered in the Documents window, whose window has no terminal);
 * then "Show in file manager" when `reveal`.
 */
export function LargeFileActions({
  projectId,
  doc,
  tool,
  services,
  reveal,
}: {
  projectId: string;
  doc: D.Doc;
  tool: LargeFileTool;
  services: DocumentsServices;
  /** Also offers "Show in file manager", last. */
  reveal: boolean;
}) {
  const path = doc.path;
  if (path === null) return null;
  const command = tool === "pager" ? pagerCommand(doc.title) : null;
  const fail = (what: string) => (e: unknown) =>
    services.notify(`Could not ${what}: ${toIpcError(e).message}`);
  const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  const openInTerminal = doc.root === "project" ? services.openInTerminal : undefined;
  return (
    <>
      {command !== null && (
        <button
          type="button"
          className="documents__notice-action"
          title={command}
          onClick={() =>
            void services.ipc.clipboardWrite("clipboard", command).catch(fail("copy the command"))
          }
        >
          Copy command
        </button>
      )}
      {/* A space between buttons: a note's actions have no margin of their own. */}
      {command !== null && openInTerminal && (
        <>
          {" "}
          <button
            type="button"
            className="documents__notice-action"
            onClick={() =>
              void Promise.resolve()
                .then(() => openInTerminal(projectId, folder))
                .catch(fail(`open ${folder || "the project folder"} in the terminal`))
            }
          >
            Open folder in terminal
          </button>
        </>
      )}
      {reveal && command !== null && " "}
      {reveal && (
        <button
          type="button"
          className="documents__notice-action"
          onClick={() =>
            void services.ipc
              .revealInFileManager(projectId, path, ...D.rootArg(doc.root))
              .catch(fail(`show ${doc.title}`))
          }
        >
          Show in file manager
        </button>
      )}
    </>
  );
}
