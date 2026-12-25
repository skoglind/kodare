import { describe, expect, it } from "vitest";
import { createClaudeWaiting, markerOf } from "./claudeWaiting";
import type { UpperState } from "../terminal/claudeInput";
import { claudeStatus } from "../test/fixtures";

const hook = claudeStatus;

/** The kind of every episode that begins in the project, its end not one. */
function episodesIn(w: ReturnType<typeof createClaudeWaiting>, id = "p1"): string[] {
  const kinds: string[] = [];
  w.subscribe((s, before) => {
    const now = s.byProject[id];
    const begun = now && now.since !== before.byProject[id]?.since;
    if (begun && now.kind !== "ended") kinds.push(now.kind);
  });
  return kinds;
}

describe("claude waiting store", () => {
  const setup = (active: string | null = null) => {
    let t = 0;
    const w = createClaudeWaiting({
      isActive: (id) => id === active,
      now: () => ++t,
    });
    return { w, s: () => w.getState(), episodes: episodesIn(w) };
  };

  it("marks a project as long as it waits, quietly once it is seen", () => {
    const { s, episodes } = setup();
    s().report("p1", hook({ state: "asking" }));
    expect(markerOf(s(), "p1")).toEqual({ kind: "asking", seen: false, since: 1 });
    s().seen("p1");
    expect(markerOf(s(), "p1")).toEqual({ kind: "asking", seen: true, since: 1 });
    s().report("p1", hook({ state: "asking", event: "Notification", at: 2 }));
    expect(markerOf(s(), "p1")).toEqual({ kind: "asking", seen: true, since: 1 });
    expect(episodes).toEqual(["asking"]);
  });

  it("clears when Claude Code goes on, and a new kind is a new episode", () => {
    const { s, episodes } = setup();
    s().report("p1", hook({ state: "asking" }));
    s().seen("p1");
    s().report("p1", hook());
    expect(markerOf(s(), "p1")).toMatchObject({ kind: "waiting", seen: false });
    s().report("p1", hook({ state: "busy" }));
    expect(markerOf(s(), "p1")).toBeNull();
    expect(s().byProject.p1).toBeUndefined();
    s().report("p1", null);
    expect(episodes).toEqual(["asking", "waiting"]);
  });

  it("one that ends in a background project is marked until the project is seen or it runs again", () => {
    const { s, episodes } = setup("p2");
    const at = (id: string, upper: UpperState) => {
      s().report(id, null);
      s().runs(id, upper);
    };
    const kind = (id: string) => markerOf(s(), id)?.kind;
    // A shell where it has not run yet, as at every start.
    at("p1", "shell");
    expect(kind("p1")).toBeUndefined();
    s().report("p1", hook());
    s().runs("p1", "claude");
    at("p1", "shell");
    at("p1", "shell");
    expect(markerOf(s(), "p1")).toEqual({ kind: "ended", seen: false, since: 2 });
    at("p1", "claude");
    expect(kind("p1")).toBeUndefined();
    at("p1", "shell");
    s().seen("p1");
    expect(kind("p1")).toBeUndefined();
    at("p1", "shell");
    expect(kind("p1")).toBeUndefined();
    // Where the user looks he sees it himself; a terminal that starts again is no end.
    at("p2", "claude");
    at("p2", "shell");
    at("p1", "claude");
    at("p1", "none");
    at("p1", "shell");
    expect(s().byProject).toEqual({});
    expect(episodes).toEqual(["waiting"]);
  });
});
