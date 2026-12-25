import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { JiraIssue, JiraList, JiraTransitions } from "../../ipc/types";
import { createSource } from "../../state/sources";
import { WidgetPane } from "../../widgets/WidgetPane";
import { jiraWidget } from "./JiraWidget";
import type { TransitionServices } from "./useTransitions";

const issue = (key: string): JiraIssue => ({
  key,
  summary: "Plan",
  status: "To Do",
  category: "new",
  issueType: "",
  priority: "",
  updated: "",
  url: "",
});
const ISSUES: JiraList = {
  kind: "issues",
  truncated: false,
  issues: [issue("ABC-1"), issue("ABC-2")],
};
const moves = (id: string, name: string, requiredFields: string[] = []): JiraTransitions => ({
  kind: "transitions",
  transitions: [{ id, name, to: "Done", requiredFields }],
});

async function show(over: Partial<TransitionServices>) {
  const services = {
    transitions: vi.fn(async () => moves("41", "Finish")),
    transition: vi.fn(async (): Promise<JiraTransitions> => ({ kind: "done" })),
    notify: vi.fn(),
    changed: vi.fn(),
    ...over,
  };
  const source = createSource<JiraList>({ fetch: async () => ISSUES, interval: null });
  render(
    <WidgetPane
      projectId="p1"
      definition={jiraWidget(() => source, services)}
      shown
      openFile={vi.fn()}
      openView={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return services;
}

const openMenu = (row: number) =>
  act(async () => void fireEvent.contextMenu(screen.getAllByRole("listitem")[row]!));

it("a status change that needs fields cannot be chosen", async () => {
  const f = await show({ transitions: async () => moves("31", "Resolve", ["Resolution"]) });
  await openMenu(1);
  fireEvent.click(screen.getByRole("menuitem", { name: /Resolve/ }));
  expect(f.transition).not.toHaveBeenCalled();
});

it("the late answer for an earlier right click does not change the menu of another issue", async () => {
  const answers: ((r: JiraTransitions) => void)[] = [];
  await show({ transitions: () => new Promise((resolve) => answers.push(resolve)) });
  await openMenu(0);
  await openMenu(1);
  await act(async () => answers[1]!(moves("2", "Second")));
  await act(async () => answers[0]!(moves("1", "First")));
  const menu = screen.getByRole("menu", { name: "Change status of ABC-2" });
  expect(within(menu).getByRole("menuitem", { name: /Second/ })).toBeInTheDocument();
  expect(within(menu).queryByRole("menuitem", { name: /First/ })).toBeNull();
});

// After an unclear failure the issue is read again; the request is never sent twice.
it.each<[JiraTransitions, string, number]>([
  [{ kind: "done" }, "info", 1],
  [{ kind: "failed", error: { kind: "unauthorized" }, message: "x" }, "error", 0],
  [{ kind: "movedAfterFailure", message: "no answer" }, "info", 1],
  [{ kind: "notMoved", message: "504", status: "In Progress" }, "warning", 1],
  [{ kind: "unknown", message: "502" }, "warning", 1],
])(
  "a status change is asked for once and what came of it is said: %o",
  async (result, level, reads) => {
    const transition = vi.fn(async () => result);
    const { notify, changed } = await show({ transition });
    await openMenu(0);
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: /Finish/ })));
    expect(transition).toHaveBeenCalledExactlyOnceWith("p1", "ABC-1", "41", "Done");
    expect(notify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("ABC-1"), level);
    expect(changed).toHaveBeenCalledTimes(reads);
  },
);
