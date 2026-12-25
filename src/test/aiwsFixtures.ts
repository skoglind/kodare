import { vi } from "vitest";
import type { AiwsStatus, Baseline, BlockPlan, BlockState } from "../ipc/types";
import type { ManagedFileServices } from "../ui/integration/ManagedFileStep";

/** `.kodare` in the project, set up. */
export const aiwsStatus = (patch: Partial<AiwsStatus> = {}): AiwsStatus => ({
  configured: ".kodare",
  source: "project",
  path: "/p/.kodare",
  wirePath: ".kodare",
  homePath: null,
  insideRoot: true,
  state: "ok",
  caution: null,
  owner: { kind: "self" },
  previous: null,
  heldBy: null,
  ...patch,
});

/** A folder outside the project. */
export const aiwsOutside = (path: string, patch: Partial<AiwsStatus> = {}): AiwsStatus =>
  aiwsStatus({ configured: path, path, wirePath: null, insideRoot: false, ...patch });

export const BASELINE: Baseline = { mtimeNs: "1", size: 1, sha256: "a" };

/** KODARE.md or an agent's own file. `text` null: missing. `state`: what it holds once it is there. */
export function managedFile(
  text: string | null,
  state: BlockState = { kind: "upToDate" },
): ManagedFileServices {
  let now = text;
  return {
    read: vi.fn(async () => (now === null ? null : { text: now, baseline: BASELINE })),
    write: vi.fn(async (_id: string, next: string) => {
      now = next;
      return { kind: "saved" as const, baseline: BASELINE };
    }),
    plan: vi.fn(async (): Promise<BlockPlan> => ({
      state: now === null ? { kind: "notInstalled" } : state,
      next: "BLOCK\n",
    })),
  };
}
