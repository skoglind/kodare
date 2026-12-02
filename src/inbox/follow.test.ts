// T-TASK-g — the follow rule both secondary windows share (the Decision Inbox window and the Tasks window).
import { describe, expect, it } from "vitest";
import type { InboxProject } from "../ipc/types";
import { followProject, newFollowMemory, type FollowRequest } from "./follow";

const project = (id: string): InboxProject => ({ id, name: id, root: `/home/u/${id}` });
const snap = (
  active: string | null,
  request: FollowRequest | null = null,
  ids = ["a", "b", "c"],
) => ({
  projects: ids.map(project),
  active,
  request,
});

describe("followProject", () => {
  it("follows the active project unless pinned; a closed project falls back to the active one", () => {
    const memory = newFollowMemory();
    let shown = followProject(snap("a"), { current: null, pinned: false }, memory);
    expect(shown).toMatchObject({ current: "a", pinned: false, active: "a" });
    shown = followProject(snap("b"), shown, memory);
    expect(shown.current).toBe("b");
    shown = followProject(snap("a"), { current: "c", pinned: true }, memory);
    expect(shown).toMatchObject({ current: "c", pinned: true });
    shown = followProject(snap("a", null, ["a", "b"]), shown, memory);
    expect(shown).toMatchObject({ current: "a", pinned: false });
    expect(followProject(snap(null, null, []), shown, memory)).toMatchObject({
      current: null,
      active: null,
    });
  });

  it("acts on a request once: pinned when it names another project; a root waits until it is open", () => {
    const memory = newFollowMemory();
    const request = { seq: 1, projectId: "b", root: null };
    let shown = followProject(snap("a", request), { current: "a", pinned: false }, memory);
    expect(shown).toMatchObject({ current: "b", pinned: true, requested: "b" });
    // The same request again changes nothing once the user follows again.
    shown = followProject(snap("a", request), { current: "a", pinned: false }, memory);
    expect(shown).toMatchObject({ current: "a", pinned: false, requested: null });
    // A request for the active project keeps a pin as it is.
    shown = followProject(
      snap("a", { seq: 2, projectId: "a", root: null }),
      { current: "c", pinned: true },
      memory,
    );
    expect(shown).toMatchObject({ current: "a", pinned: true });
    const root = { seq: 3, projectId: null, root: "/home/u/d" };
    shown = followProject(snap("a", root), { current: "a", pinned: false }, memory);
    expect(shown.current).toBe("a");
    shown = followProject(snap("a", root, ["a", "d"]), shown, memory);
    expect(shown).toMatchObject({ current: "d", pinned: true });
  });
});
