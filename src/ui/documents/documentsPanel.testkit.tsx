// The Documents panel rendered with fake services, for the panel's tests split by view (T-INV-68, DOC-26): `setup`
// opens a panel over an in-memory disk; the helpers find its tabs and the active document's editor.
import { act, render, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import type {
  Baseline,
  DirEntry,
  FileBlame,
  CommitDetail,
  CommitDiff,
  GitLog,
  FileContent,
  FileDiff,
  WriteOutcome,
} from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createDocumentsStore, type DocumentsStoreApi } from "../../state/documentsStore";
import { editorOf, textOf, typeText } from "../../test/editor";
import type { EditorCache } from "./CodeView";
import { DocumentsPanel } from "./DocumentsPanel";
import type { DocumentsServices } from "./DocumentsHost";
import { TrustNotice } from "./TrustNotice";
import { DraftRecovery } from "./DraftRecovery";

export const base = (n: number): Baseline => ({ mtimeNs: String(n), size: n, sha256: `h${n}` });
export const dir = (path: string): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind: "dir",
  symlink: false,
  outsideRoot: false,
  broken: false,
  excluded: false,
});

/** A file that cannot be edited here: its Markdown preview is the read-only one. */
export const ro = (text: string): FileContent => ({
  kind: "text",
  text,
  editable: false,
  baseline: base(text.length),
});

export function setup(
  files: Record<string, FileContent | string> = {},
  folder = "",
  extra: Partial<DocumentsServices> = {},
  /** The main window's panel, or the Documents window's (TASK-000090). */
  place: "panel" | "window" = "panel",
) {
  const disk: Record<string, FileContent | string> = {
    "a.txt": "alpha",
    "b.txt": "beta",
    ...files,
  };
  const ipc = {
    fsReadFile: vi.fn(async (_id: string, path: string, asText = false): Promise<FileContent> => {
      const f = disk[path];
      if (f === undefined) throw new IpcError("NotFound", `${path} does not exist`);
      if (path.endsWith(".svg") && !asText && typeof f === "string")
        return { kind: "image", mime: "image/svg+xml", size: f.length };
      return typeof f === "string"
        ? { kind: "text", text: f, editable: true, baseline: base(f.length) }
        : f;
    }),
    fsWriteFile: vi.fn(
      async (
        _id: string,
        path: string,
        content: string,
        expected: Baseline | null,
      ): Promise<WriteOutcome> => {
        if (expected === null && disk[path] !== undefined)
          return { kind: "conflict", current: base(1) };
        disk[path] = content;
        return { kind: "saved", baseline: base(content.length) };
      },
    ),
  };
  const services: DocumentsServices = {
    ipc: {
      fsListDir: vi.fn(async (_id: string, path: string) => {
        if (path === "gone") throw new IpcError("NotFound", "gone does not exist");
        return {
          entries:
            path === "" ? [dir("docs"), dir("src")] : path === "docs" ? [dir("docs/notes")] : [],
          limited: false,
        };
      }),
      fsReadImage: vi.fn(async () => new ArrayBuffer(4)),
      openUrl: vi.fn(async () => undefined),
      clipboardWrite: vi.fn(async () => undefined),
      fsBackups: vi.fn(async (_id: string, path: string) =>
        path === "a.txt"
          ? [
              { name: "2.bak", timeMs: Date.UTC(2026, 10, 26, 12, 0), size: 5 },
              { name: "1.bak", timeMs: Date.UTC(2026, 10, 26, 11, 0), size: 3 },
            ]
          : [],
      ),
      pageToken: vi.fn(async () => "tok"),
      pageOpenExternal: vi.fn(async () => undefined),
      revealInFileManager: vi.fn(async () => undefined),
      gitDiff: vi.fn(async (): Promise<FileDiff> => ({
        kind: "diff",
        text: "diff --git a/a.txt b/a.txt\n@@ -1 +1 @@\n-old\n+alpha\n",
        untracked: false,
        truncated: false,
        staged: false,
        unstaged: true,
      })),
      gitCommit: vi.fn(async (): Promise<CommitDetail> => ({ kind: "notFound" })),
      gitCommitDiff: vi.fn(async (): Promise<CommitDiff> => ({ kind: "notFound" })),
      gitHistory: vi.fn(async (): Promise<GitLog> => ({ kind: "notRepository" })),
      gitBlame: vi.fn(async (_id: string, path: string): Promise<FileBlame> =>
        path === "a.txt"
          ? {
              kind: "blame",
              commits: [
                {
                  hash: "abcdef12",
                  author: "Ann",
                  time: 1_700_000_000,
                  summary: "Add alpha",
                  uncommitted: false,
                },
              ],
              lines: [0],
            }
          : { kind: "unavailable" },
      ),
      fsBackupRead: vi.fn(async (_id: string, _path: string, name: string) =>
        name === "1.bak" ? "old" : "alpha",
      ),
    },
    notify: vi.fn(),
    formatJs: vi.fn(async (t: string) =>
      t.includes("@@")
        ? { ok: false as const, message: "Unexpected token", line: 1 }
        : { ok: true as const, text: t.replace(/;/g, ";\n") },
    ),
    explorerFolder: () => folder,
    editorsFor: () => editors,
    ...extra,
  };
  const store = createDocumentsStore("p1", ipc, vi.fn());
  current = store;
  const editors: EditorCache = new Map();
  // The project's questions in the notice strip (ProjectView renders them there, TASK-000085): beside the panel here.
  const drafts = services.drafts?.("p1");
  const panel = () => (
    <>
      {services.trust && <TrustNotice projectId="p1" trust={services.trust} />}
      {drafts && <DraftRecovery drafts={drafts} />}
      <DocumentsPanel projectId="p1" store={store} services={services} place={place} />
    </>
  );
  const view = render(panel());
  /** Hides and shows the panel again (as toggling Documents does: it unmounts). */
  const remount = () => {
    view.unmount();
    render(panel());
  };
  return { store, ipc, disk, services, remount };
}

/** The documents' tab row (not the panel's "Documents | Settings" tabs, D-095). */
export const docTabs = () =>
  screen.queryByRole("tablist", { name: "Open documents" })
    ? within(screen.getByRole("tablist", { name: "Open documents" })).queryAllByRole("tab")
    : [];
export const tab = (title: string) => screen.getByRole("tab", { name: new RegExp(`^${title}`) });
let current: DocumentsStoreApi;
export const activeTitle = () => {
  const s = current.getState();
  return s.docs.find((d) => d.id === s.activeId)!.title;
};
/** The active document's editor surface (CodeMirror). */
export const editor = () => editorOf(activeTitle());
export const text = () => textOf(activeTitle());
export const type = (value: string) => act(() => typeText(activeTitle(), value));
