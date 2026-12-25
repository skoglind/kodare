// Nothing runs the command: the user pastes it.
import { Button } from "../common/Button";
import { toIpcError } from "../../ipc/errors";
import * as D from "../../state/documents";
import { parentOf } from "../../state/explorer";
import type { DocumentsServices } from "./DocumentsHost";

type LargeFileTool = "pager" | "image" | "pdf";

export const toolFor = (name: string): LargeFileTool =>
  D.isPdf(name) ? "pdf" : D.isImageName(name) ? "image" : "pager";

/** POSIX quoting does not cover these in every shell: a C0/C1 control, DEL, a backslash (fish). */
const unquotable = (c: string) => {
  const n = c.codePointAt(0)!;
  return n < 0x20 || (n >= 0x7f && n <= 0x9f) || c === "\\";
};

/**
 * Quoted the way `terminal_cd` quotes its `cd`; `--` so a name starting with `-` is no option. Null
 * for a name that cannot be quoted safely.
 */
export function pagerCommand(name: string): string | null {
  if ([...name].some(unquotable)) return null;
  return `less -- '${name.replaceAll("'", "'\\''")}'`;
}

export function LargeFileActions({
  projectId,
  doc,
  tool,
  services,
}: {
  projectId: string;
  doc: D.Doc;
  tool: LargeFileTool;
  services: DocumentsServices;
}) {
  const path = doc.path;
  if (path === null) return null;
  const command = tool === "pager" ? pagerCommand(doc.title) : null;
  const fail = (what: string) => (e: unknown) =>
    services.notify(`Could not ${what}: ${toIpcError(e).message}`);
  const folder = parentOf(path);
  const openInTerminal = doc.root === "project" ? services.openInTerminal : undefined;
  return (
    <>
      {command !== null && (
        <Button
          className="documents__notice-action"
          title={command}
          onClick={() =>
            void services.ipc.clipboardWrite("clipboard", command).catch(fail("copy the command"))
          }
        >
          Copy less command
        </Button>
      )}
      {/* A note's actions have no margin of their own. */}
      {command !== null && openInTerminal && (
        <>
          {" "}
          <Button
            className="documents__notice-action"
            onClick={() =>
              void openInTerminal(projectId, folder).catch(
                fail(`open ${folder || "the project folder"} in the terminal`),
              )
            }
          >
            Open folder in terminal
          </Button>
        </>
      )}
      {command !== null && " "}
      <Button
        className="documents__notice-action"
        onClick={() =>
          void services.ipc
            .revealInFileManager(projectId, path, doc.root)
            .catch(fail(`show ${doc.title}`))
        }
      >
        Show in file manager
      </Button>
    </>
  );
}
