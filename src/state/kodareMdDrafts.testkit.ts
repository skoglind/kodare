// Test helpers for the KODARE.md drafts and Kodare's section (TASK-000069).
import type { BlockPlan } from "../ipc/types";

/** A stand-in for `managed_block_plan`: "SECTION" first is Kodare's section; "HAND" a hand edit; "BROKEN" markers. */
export async function fakePlan(_id: string, text: string, confirmed: boolean): Promise<BlockPlan> {
  if (text.includes("BROKEN"))
    return {
      state: { kind: "malformed", reason: "line 1: x" },
      next: null,
      refused: "fix them by hand",
    };
  if (text.includes("HAND"))
    return {
      state: { kind: "userModified", installed: 1 },
      next: confirmed ? text.replace("HAND", "SECTION") : null,
      refused: confirmed ? null : "confirm first",
    };
  if (text.startsWith("SECTION\n"))
    return { state: { kind: "upToDate" }, next: text, refused: null };
  return { state: { kind: "notInstalled" }, next: `SECTION\n\n${text}`, refused: null };
}
