// T-M5-07/08 — how the AI workspace is shown: state texts, owner and lock notes, the actions per state.
import { describe, expect, it } from "vitest";
import type { AiwsStatus } from "../ipc/types";
import {
  aiwsActions,
  cautionNote,
  folderName,
  hasOwnNode,
  holderText,
  insideBadgePath,
  ownerNotes,
  shownAiwsPath,
} from "./aiwsView";

const status = (patch: Partial<AiwsStatus> = {}): AiwsStatus => ({
  configured: "/ai/p",
  source: "project",
  path: "/ai/p",
  wirePath: null,
  homePath: null,
  insideRoot: false,
  state: "ok",
  needsConfirmation: true,
  caution: null,
  owner: { kind: "self" },
  previous: null,
  heldBy: null,
  ...patch,
});

const other = { kind: "other", projectId: "q", projectRoot: "/w/q", name: "q" } as const;
const held = { projectRoot: "/w/q", name: "q", pid: 7, thisProject: false };

describe("aiwsView", () => {
  it("offers only the actions each state allows", () => {
    expect(aiwsActions(status())).toEqual(["initialize"]);
    expect(aiwsActions(status({ state: "missing", owner: null }))).toEqual(["create"]);
    // No separate confirmation: the project trust (D-135).
    expect(aiwsActions(status({ state: "unconfirmed", owner: null }))).toEqual(["trust"]);
    expect(aiwsActions(status({ state: "notADirectory", owner: null }))).toEqual(["checkAgain"]);
    expect(aiwsActions(status({ state: "inaccessible", owner: null }))).toEqual(["checkAgain"]);
    expect(aiwsActions(status({ state: "refused", owner: null }))).toEqual(["checkAgain"]);
    expect(aiwsActions(status({ state: "notWritable" }))).toEqual([]);
    // Another project's record or an unreadable one: take ownership, nothing written before that.
    expect(aiwsActions(status({ owner: other }))).toEqual(["takeOwnership"]);
    expect(aiwsActions(status({ owner: { kind: "unreadable", reason: "bad" } }))).toEqual([
      "takeOwnership",
    ]);
    // Moved: the record follows at the next write; nothing to take.
    expect(aiwsActions(status({ owner: { kind: "moved", previousRoot: "/old" } }))).toEqual([
      "initialize",
    ]);
    // Another open project holds the lock: only checking again (close it there), never taking it over.
    expect(aiwsActions(status({ owner: other, heldBy: held }))).toEqual(["checkAgain"]);
    expect(aiwsActions(status({ heldBy: held }))).toEqual(["checkAgain"]);
    expect(aiwsActions(status({ state: "notWritable", heldBy: held }))).toEqual(["checkAgain"]);
  });

  it("says a refusal as an error and a sensitive folder as a warning (D-143)", () => {
    expect(cautionNote(status())).toBeNull();
    expect(cautionNote(status({ state: "refused", caution: "it is your home folder" }))).toEqual({
      tone: "error",
      text: "Refused: it is your home folder.",
    });
    expect(cautionNote(status({ caution: "it contains the project folder" }))).toMatchObject({
      tone: "warning",
    });
  });

  it("names the other project and the lock holder", () => {
    expect(ownerNotes(status())).toEqual([]);
    const [shared] = ownerNotes(status({ owner: other }));
    expect(shared).toMatchObject({ tone: "warning" });
    expect(shared!.text).toContain("the project q (/w/q)");
    expect(shared!.text).toContain("take ownership if q no longer uses it");
    expect(
      ownerNotes(status({ owner: { kind: "moved", previousRoot: "/old/p" } }))[0]!.text,
    ).toContain("/old/p");
    expect(
      ownerNotes(status({ owner: { kind: "unreadable", reason: "not JSON" } }))[0],
    ).toMatchObject({
      tone: "error",
    });
    const lock = ownerNotes(status({ heldBy: held }));
    expect(lock[0]!.text).toContain("In use by the project q (/w/q)");
    expect(lock[0]!.text).toContain("until that project is closed there");
    expect(holderText({ ...held, thisProject: true })).toBe(
      "this project, open in another Kodare window (process 7)",
    );
    expect(holderText({ projectRoot: null, name: null, pid: null, thisProject: false })).toBe(
      "another project open in Kodare",
    );
  });

  it("has its own node only outside the project; inside, its folder gets the badge (D-138)", () => {
    expect(hasOwnNode(null)).toBe(false);
    expect(hasOwnNode(status())).toBe(true);
    const inside = status({ insideRoot: true, wirePath: "docs/ai", path: "/p/docs/ai" });
    expect(hasOwnNode(inside)).toBe(false);
    expect(insideBadgePath(inside)).toBe("docs/ai");
    expect(insideBadgePath(status())).toBeNull();
    expect(insideBadgePath(status({ insideRoot: true, wirePath: "" }))).toBeNull();
    // A refused folder (D-143) is not the AI workspace: no badge.
    expect(insideBadgePath({ ...inside, state: "refused" })).toBeNull();
    expect(shownAiwsPath(inside)).toBe("docs/ai");
    expect(shownAiwsPath(status())).toBe("/ai/p");
    expect(folderName("/ai/proj/")).toBe("proj");
    expect(folderName("/")).toBe("/");
  });
});
