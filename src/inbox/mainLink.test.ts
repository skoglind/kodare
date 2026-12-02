// T-M7-07 — the main window's side of the Inbox window: its unsent answers named in the close question (with the main
// window's own), "Save all" stopping the close and showing them, and its file links opened in Documents.
import { describe, expect, it, vi } from "vitest";
import type { InboxMainEvent } from "../ipc/types";
import { createCloseFlow } from "../state/closeFlow";
import { createInboxLink, unsentAnswerItems } from "./mainLink";

describe("the Inbox link of the main window", () => {
  it("keeps the Inbox window's unsent answers per project and opens its file links", async () => {
    let push: (e: InboxMainEvent) => void = () => undefined;
    const openFile = vi.fn();
    const openDecision = vi.fn();
    const showProject = vi.fn();
    const openTask = vi.fn();
    const openSettings = vi.fn();
    const link = createInboxLink({
      listen: async (on) => void (push = on),
      openFile,
      openDecision,
      showProject,
      openTask,
      openSettings,
    });
    await link.start();
    await link.start();
    push({
      kind: "drafts",
      drafts: [
        { projectId: "p1", decisionId: "DEC-000003", title: "Pick" },
        { projectId: "p2", decisionId: "DEC-000001", title: "" },
      ],
    });
    expect(link.drafts("p1")).toEqual([
      { projectId: "p1", decisionId: "DEC-000003", title: "Pick" },
    ]);
    push({ kind: "openFile", projectId: "p1", path: "src/a.rs", line: 4 });
    expect(openFile).toHaveBeenCalledWith("p1", "src/a.rs", 4);
    // A clicked desktop notification (D-187).
    push({ kind: "openDecision", projectId: "p1", decisionId: "DEC-000003" });
    expect(openDecision).toHaveBeenCalledWith("p1", "DEC-000003");
    // A clicked "Claude Code is asking you" notification (T-INV-19).
    push({ kind: "showProject", projectId: "p2" });
    expect(showProject).toHaveBeenCalledWith("p2");
    // A card of the Tasks window (T-TASK-e).
    push({ kind: "openTask", projectId: "p1", taskId: "TASK-000004" });
    expect(openTask).toHaveBeenCalledWith("p1", "TASK-000004");
    // The Inbox window's auto mode chip (T-INV-48).
    push({ kind: "openSettings", projectId: "p2" });
    expect(openSettings).toHaveBeenCalledWith("p2");
    push({ kind: "drafts", drafts: [] });
    expect(link.drafts("p1")).toEqual([]);
  });

  it("a channel that cannot be set up lists nothing", async () => {
    const link = createInboxLink({
      listen: () => Promise.reject(new Error("no")),
      openFile: vi.fn(),
      openDecision: vi.fn(),
    });
    await expect(link.start()).resolves.toBeUndefined();
    expect(link.drafts("p1")).toEqual([]);
  });
});

describe("unsent answers in the close question", () => {
  const services = () => ({
    here: [{ projectId: "p1", decisionId: "DEC-000002", mode: "correct" as const }],
    there: [{ projectId: "p1", decisionId: "DEC-000003", title: "Pick a colour" }],
    title: (id: string) => (id === "DEC-000002" ? "Storage format" : null),
    showHere: vi.fn(),
    showThere: vi.fn(),
    notify: vi.fn(),
  });

  it("names both windows' answers", () => {
    expect(unsentAnswerItems(services()).map((i) => i.title)).toEqual([
      "Correction of DEC-000002 — Storage format (not saved)",
      "Answer to DEC-000003 — Pick a colour (not saved, Decision Inbox window)",
    ]);
  });

  it("are listed with the documents; Save all stops the close and shows the answer, Discard closes", async () => {
    const s = services();
    const flow = createCloseFlow({
      projects: () => [{ id: "p1", name: "alpha" }],
      documents: () => undefined,
      other: () => unsentAnswerItems(s),
      show: vi.fn(),
      terminals: async () => [],
      notify: vi.fn(),
    });
    const first = flow.confirm(["p1"], { window: true });
    await vi.waitFor(() => expect(flow.store.getState().question?.kind).toBe("unsaved"));
    const q = flow.store.getState().question!;
    expect(q.kind === "unsaved" && q.items.map((i) => i.id)).toEqual([
      "decision-answer:DEC-000002",
      "inbox-answer:DEC-000003",
    ]);
    flow.store.getState().answer("save");
    expect(await first).toBe(false);
    // The first one that cannot be saved here is shown and said; the close stops.
    expect(s.showHere).toHaveBeenCalledWith("DEC-000002");
    expect(s.notify).toHaveBeenCalledWith(
      "Review and save the answer to DEC-000002 in its decision tab, or close again and choose Discard.",
    );

    const second = flow.confirm(["p1"], { window: true });
    await vi.waitFor(() => expect(flow.store.getState().question?.kind).toBe("unsaved"));
    flow.store.getState().answer("discard");
    expect(await second).toBe(true);
  });

  it("an Inbox window answer is shown there", async () => {
    const s = services();
    const [, there] = unsentAnswerItems(s);
    expect(await there!.save()).toBe(false);
    there!.show();
    expect(s.showThere).toHaveBeenCalledWith("DEC-000003");
    expect(s.notify).toHaveBeenCalledWith(
      "Review and save the answer to DEC-000003 in the Decision Inbox window, or close again and choose Discard.",
    );
  });
});
