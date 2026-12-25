import { act, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ChangedFile, FileDiff, GitChanges } from "../../ipc/types";
import { createSource } from "../../state/sources";
import { ChangesView } from "./ChangesView";

const file = (display: string, over: Partial<ChangedFile> = {}): ChangedFile => ({
  display,
  path: display,
  state: "unstaged",
  code: ".M",
  from: null,
  stamp: "1",
  ...over,
});
const changes = (files: ChangedFile[], over = {}): GitChanges => ({
  kind: "changes",
  files,
  more: 0,
  untrackedSkipped: false,
  slow: false,
  ...over,
});
const DIFF: FileDiff = {
  kind: "diff",
  text: "@@ -1 +1 @@\n-old\n+new\n",
  untracked: false,
  truncated: false,
  staged: false,
  unstaged: true,
};

async function show(first: GitChanges) {
  let now = first;
  const source = createSource({ fetch: async () => now, interval: null });
  const gitDiff = vi.fn(async (_id: string, _path: string) => DIFF);
  await act(async () => {
    render(
      <ChangesView
        projectId="p1"
        tabKey="u1"
        source={source}
        services={{ gitDiff, comment: vi.fn(), copy: vi.fn() }}
        openFile={vi.fn()}
        openHistory={vi.fn()}
      />,
    );
  });
  const put = (next: GitChanges) =>
    act(async () => {
      now = next;
      source.trigger();
    });
  return { gitDiff, put };
}
const rows = () =>
  within(screen.getByRole("list", { name: "Changed files" })).getAllByRole("listitem");

it("only what changed on disk is read again, and a file that is committed goes", async () => {
  const { gitDiff, put } = await show(changes([file("a.ts"), file("b.ts")]));
  expect(gitDiff).toHaveBeenCalledTimes(2);
  await put(changes([file("a.ts"), file("b.ts", { stamp: "2" })]));
  expect(gitDiff.mock.calls.map((c) => c[1])).toEqual(["a.ts", "b.ts", "b.ts"]);
  await put(changes([file("b.ts", { stamp: "2" })]));
  expect(rows()).toHaveLength(1);
  expect(gitDiff).toHaveBeenCalledTimes(3);
  await put(changes([]));
  expect(screen.getByText("No uncommitted changes")).toBeVisible();
});

it("says that new files were not counted, also when nothing else changed", async () => {
  const { put } = await show(changes([file("a.ts")], { untrackedSkipped: true }));
  expect(screen.getByText("New files not counted")).toBeVisible();
  await put(changes([], { untrackedSkipped: true }));
  expect(screen.getByText("New files not counted")).toBeVisible();
  expect(screen.queryByText("No uncommitted changes")).toBeNull();
});
