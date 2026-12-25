import { vi } from "vitest";
import type { FileWrite } from "../ipc/commands";
import { IpcError, type Baseline, type FileContent, type WriteOutcome } from "../ipc/types";
import { isImageName } from "../state/documents";

/** The text itself stands for its hash. */
export const baselineOf = (text: string): Baseline => ({
  mtimeNs: "1",
  size: text.length,
  sha256: text,
});

export const textFile = (text: string): FileContent => ({
  kind: "text",
  text,
  editable: true,
  baseline: baselineOf(text),
});

/**
 * As strict as the backend: a write that was made from another version than the one on disk is a
 * conflict. A file outside the project is `<root>:<path>`.
 */
export function fakeDisk(files: Record<string, string>) {
  const disk: Record<string, string> = { ...files };
  const at = (path: string, root = "project") => (root === "project" ? path : `${root}:${path}`);
  let noBackup: string | null = null;
  const fsReadFile = vi.fn(
    async (
      _id: string,
      path: string,
      _asText?: boolean,
      root?: string,
      _known?: string,
    ): Promise<FileContent> => {
      const text = disk[at(path, root)];
      if (text === undefined) throw new IpcError("NotFound", `${path} does not exist`);
      if (isImageName(path)) return { kind: "image", mime: "image/png", size: text.length };
      return textFile(text);
    },
  );
  const fsWriteFile = vi.fn(
    async (_id: string, path: string, text: string, how: FileWrite): Promise<WriteOutcome> => {
      const now = disk[at(path, how.root)];
      if (!how.force && now !== how.expected?.sha256)
        return { kind: "conflict", current: now === undefined ? null : baselineOf(now) };
      if (noBackup !== null && !how.noBackup) throw new IpcError("BackupFailed", noBackup);
      disk[at(path, how.root)] = text;
      return { kind: "saved", baseline: baselineOf(text) };
    },
  );
  return {
    disk,
    fsReadFile,
    fsWriteFile,
    /** Until null: a save that wants a backup fails with this. */
    failBackups: (message: string | null) => void (noBackup = message),
  };
}
