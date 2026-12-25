import { useEffect, useRef, useState } from "react";
import type { FileBlame } from "../../ipc/types";
import type { BlameData } from "./blame";

interface BlameOptions {
  projectId: string;
  path: string | null;
  enabled: boolean;
  /** Changes when the file on disk changes. */
  version: string;
  text: string;
  dirty: boolean;
  gitBlame?(projectId: string, path: string): Promise<FileBlame>;
  gitChanges?(projectId: string, listener: () => void): () => void;
}

export function useBlame(o: BlameOptions): BlameData | null {
  const [blame, setBlame] = useState<BlameData | null>(null);
  const [tick, setTick] = useState(0);
  const latest = useRef(o);
  latest.current = o;
  const { projectId, path, enabled, version, gitBlame, gitChanges } = o;
  const on = enabled && path !== null && !!gitBlame;

  useEffect(() => {
    if (!on || !gitChanges) return;
    return gitChanges(projectId, () => setTick((t) => t + 1));
  }, [on, projectId, gitChanges]);

  useEffect(() => {
    if (!on) {
      setBlame(null);
      return;
    }
    // The file on disk is not the text: keep the blame the editor moves along.
    if (latest.current.dirty) return;
    const text = latest.current.text.replace(/\r\n?/g, "\n");
    let current = true;
    gitBlame!(projectId, path!).then(
      (b) => {
        if (!current) return;
        setBlame(b.kind === "blame" ? { commits: b.commits, lines: b.lines, text } : null);
      },
      () => current && setBlame(null),
    );
    return () => {
      current = false;
    };
  }, [on, projectId, path, version, tick, gitBlame]);

  return on ? blame : null;
}
