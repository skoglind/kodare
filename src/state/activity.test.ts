// T-M2-07 — tab marker state (AC-M2-24).
import { describe, expect, it } from "vitest";
import { FakeBackend } from "../test/fixtures";
import { createActivityStore, linkActivity, projectActivity } from "./activity";
import { createProjectStore } from "./projectStore";

describe("activity store", () => {
  it("a project is busy while any of its terminals runs a job", () => {
    const a = createActivityStore();
    const s = () => a.getState();
    s().setBusy("p1", "claude", true);
    s().setBusy("p1", "personal", true);
    s().setBusy("p1", "claude", false);
    expect(projectActivity(s(), "p1").busy).toBe(true);
    s().setBusy("p1", "personal", false);
    expect(projectActivity(s(), "p1")).toEqual({ busy: false, unseen: false });
    expect(projectActivity(s(), "p2").busy).toBe(false);
  });

  it("repeated reports of the same state do not notify subscribers", () => {
    const a = createActivityStore();
    let n = 0;
    a.subscribe(() => n++);
    a.getState().setBusy("p1", "claude", true);
    a.getState().setBusy("p1", "claude", true);
    a.getState().setBusy("p1", "personal", false);
    a.getState().markUnseen("p1");
    a.getState().markUnseen("p1");
    a.getState().clearUnseen("p2");
    a.getState().forget("p3");
    expect(n).toBe(2);
  });
});

describe("linkActivity", () => {
  it("clears unseen output when a project is activated and forgets closed projects", async () => {
    const projects = createProjectStore(new FakeBackend());
    const activity = createActivityStore();
    linkActivity(activity, projects);
    const p = () => projects.getState();
    const a = () => activity.getState();
    const one = (await p().open("/one"))!;
    const two = (await p().open("/two"))!;
    a().markUnseen(one);
    a().setBusy(one, "claude", true);
    expect(projectActivity(a(), one)).toEqual({ busy: true, unseen: true });

    p().activate(one);
    expect(projectActivity(a(), one)).toEqual({ busy: true, unseen: false });

    a().markUnseen(two);
    await p().close(one);
    expect(a().busy[one]).toBeUndefined();
    // Closing the active tab activates "two", which clears its marker.
    expect(projectActivity(a(), two).unseen).toBe(false);
  });
});
