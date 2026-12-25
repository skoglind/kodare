import { act, render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { CommitDetail } from "../../ipc/types";
import { CommitView } from "./CommitView";

it("direction overrides in a commit are shown as U+FFFD, wherever they stand", async () => {
  const odd = (what: string) => `${what}\u202Egnp.exe`;
  const detail: CommitDetail = {
    kind: "commit",
    hash: "b".repeat(40),
    message: `${odd("subject")}\n\n${odd("body")}`,
    author: odd("author"),
    email: "ada@example.com",
    time: 1_764_158_700,
    committer: odd("committer"),
    commitTime: 1_764_158_700,
    parents: [],
    files: [
      {
        code: "M",
        display: odd("file"),
        path: odd("file"),
        from: null,
        repoPath: odd("file"),
        repoFrom: null,
      },
    ],
    more: false,
    github: null,
  };
  const text = `@@ -1 +1 @@\n+${odd("line")}\n`;
  render(
    <CommitView
      projectId="p1"
      hash="bbb2222"
      services={{
        gitCommit: async () => detail,
        gitCommitDiff: async () => ({ kind: "diff", text, truncated: false }),
        copy: vi.fn(),
        openUrl: vi.fn(),
        notify: vi.fn(),
        comment: vi.fn(),
      }}
      openFile={vi.fn()}
      openCommit={vi.fn()}
      openHistory={vi.fn()}
    />,
  );
  await act(async () => undefined);
  for (const what of ["subject", "body", "author", "committer", "file", "line"])
    expect(document.body).toHaveTextContent(`${what}\uFFFDgnp.exe`);
  expect(document.body.innerHTML).not.toContain("\u202E");
});
