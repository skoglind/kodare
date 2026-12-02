// T-INV-36 — the commit document: message, author, parents, changed files and each file's change in that commit.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CommitDetail, CommitDiff, CommitFile } from "../../ipc/types";
import { CommitView, OPEN_ALL_FILES, type CommitViewServices } from "./CommitView";

const HASH = "bbb2222000000000000000000000000000000000";
const PARENT = "aaa1111000000000000000000000000000000000";

const file = (patch: Partial<CommitFile>): CommitFile => ({
  code: "M",
  display: "src/a.ts",
  path: "src/a.ts",
  from: null,
  repoPath: "src/a.ts",
  repoFrom: null,
  ...patch,
});

const FILES: CommitFile[] = [
  file({}),
  file({
    code: "R",
    display: "src/new.ts",
    path: "src/new.ts",
    from: "src/old.ts",
    repoPath: "src/new.ts",
    repoFrom: "src/old.ts",
  }),
  file({ code: "D", display: "src/gone.ts", path: "src/gone.ts", repoPath: "src/gone.ts" }),
  file({ code: "A", display: "../other/x.ts", path: null, repoPath: "other/x.ts" }),
];

const DETAIL: CommitDetail = {
  kind: "commit",
  hash: HASH,
  message: "Add the thing\n\nBecause it was missing.\nSecond line.",
  author: "Ada",
  email: "ada@example.com",
  time: 1_764_158_700,
  committer: null,
  commitTime: 1_764_158_700,
  parents: [PARENT],
  files: FILES,
  more: false,
  github: "owner/repo",
};

const DIFF: CommitDiff = {
  kind: "diff",
  text: "diff --git a/src/a.ts b/src/a.ts\n@@ -1,2 +1,2 @@\n ctx\n-old\n+new\n",
  truncated: false,
};

async function show(detail: CommitDetail = DETAIL, patch: Partial<CommitViewServices> = {}) {
  const services = {
    gitCommit: vi.fn(async (): Promise<CommitDetail> => detail),
    gitCommitDiff: vi.fn(async (): Promise<CommitDiff> => DIFF),
    copy: vi.fn(async () => undefined),
    openUrl: vi.fn(async () => undefined),
    notify: vi.fn(),
    ...patch,
  };
  const openFile = vi.fn();
  const openCommit = vi.fn();
  const openHistory = vi.fn();
  render(
    <CommitView
      projectId="p1"
      hash="bbb2222"
      services={services}
      openFile={openFile}
      openCommit={openCommit}
      openHistory={openHistory}
    />,
  );
  await act(async () => undefined);
  return { services, openFile, openCommit, openHistory };
}

const toggles = () =>
  within(screen.getByRole("list", { name: "Changed files" }))
    .getAllByRole("button")
    .filter((b) => b.classList.contains("commit-doc__toggle"));

describe("Commit document (T-INV-36)", () => {
  it("shows the subject, the message, the author and date, and the parents", async () => {
    const { services, openCommit } = await show();
    expect(services.gitCommit).toHaveBeenCalledWith("p1", "bbb2222");
    expect(screen.getByRole("heading", { name: "Add the thing" })).toBeInTheDocument();
    expect(document.querySelector(".commit-doc__body")!.textContent).toBe(
      "Because it was missing.\nSecond line.",
    );
    expect(screen.getByText(HASH)).toBeInTheDocument();
    expect(screen.getByText(/Ada <ada@example\.com>/)).toBeInTheDocument();
    // The committer is the author: not named twice.
    expect(screen.queryByText("Committer")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "aaa11110" }));
    expect(openCommit).toHaveBeenCalledWith(PARENT);
    expect(screen.getByRole("heading", { name: "4 changed files" })).toBeInTheDocument();
  });

  it("copies the hash and opens the commit on GitHub, with notices", async () => {
    const { services } = await show();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Copy hash" })));
    expect(services.copy).toHaveBeenCalledWith(HASH);
    expect(services.notify).toHaveBeenCalledWith(`Copied the hash ${HASH}.`, "info");
    vi.mocked(services.openUrl).mockRejectedValueOnce({
      kind: "unavailable",
      message: "no browser",
    });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Open on GitHub" })));
    expect(services.openUrl).toHaveBeenCalledWith(`https://github.com/owner/repo/commit/${HASH}`);
    expect(services.notify).toHaveBeenLastCalledWith(
      "Could not open the link: no browser",
      "error",
    );
  });

  it("a small commit shows every file's change; a line opens the file as it is now", async () => {
    expect(FILES.length).toBeLessThanOrEqual(OPEN_ALL_FILES);
    const { services, openFile } = await show();
    expect(toggles().map((t) => t.getAttribute("aria-expanded"))).toEqual([
      "true",
      "true",
      "true",
      "true",
    ]);
    // Each file's change in this commit, a rename with its origin.
    expect(services.gitCommitDiff).toHaveBeenCalledWith("p1", HASH, "src/a.ts", null);
    expect(services.gitCommitDiff).toHaveBeenCalledWith("p1", HASH, "src/new.ts", "src/old.ts");
    expect(services.gitCommitDiff).toHaveBeenCalledWith("p1", HASH, "other/x.ts", null);
    const pre = screen.getByLabelText("Changes in src/a.ts");
    fireEvent.doubleClick(pre.querySelector(".diff__line--add")!);
    expect(openFile).toHaveBeenCalledWith("src/a.ts", 2);
    // A deleted file and one outside the project: their lines open nothing.
    expect(
      screen.getByLabelText("Changes in src/gone.ts").querySelector(".diff__gutter--opens"),
    ).toBeNull();
    expect(
      screen.getByLabelText("Changes in ../other/x.ts").querySelector(".diff__gutter--opens"),
    ).toBeNull();
  });

  it("files open as they are now or their history; deleted and outside files cannot be opened", async () => {
    const { openFile, openHistory } = await show();
    const list = within(screen.getByRole("list", { name: "Changed files" }));
    const opens = list.getAllByRole("button", { name: "Open file" });
    expect(opens).toHaveLength(2);
    fireEvent.click(opens[1]!);
    expect(openFile).toHaveBeenCalledWith("src/new.ts", null);
    fireEvent.click(list.getAllByRole("button", { name: "History" })[2]!);
    expect(openHistory).toHaveBeenCalledWith("src/gone.ts");
    expect(list.getByText("outside the project")).toBeInTheDocument();
  });

  it("a larger commit shows its files closed; a file opens its change; the list is one tab stop", async () => {
    const many = Array.from({ length: OPEN_ALL_FILES + 1 }, (_, i) =>
      file({ display: `f${i}.ts`, path: `f${i}.ts`, repoPath: `f${i}.ts` }),
    );
    const { services } = await show({ ...DETAIL, files: many });
    const rows = toggles();
    expect(rows.map((t) => t.getAttribute("aria-expanded"))).toEqual(many.map(() => "false"));
    expect(services.gitCommitDiff).not.toHaveBeenCalled();
    expect(rows.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1, -1, -1]);
    rows[0]!.focus();
    fireEvent.keyDown(rows[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1]!, { key: "End" });
    expect(document.activeElement).toBe(rows[5]);
    await act(async () => fireEvent.click(rows[5]!));
    expect(rows[5]).toHaveAttribute("aria-expanded", "true");
    expect(services.gitCommitDiff).toHaveBeenCalledWith("p1", HASH, "f5.ts", null);
    expect(document.getElementById(rows[5]!.getAttribute("aria-controls")!)).toHaveTextContent(
      "+new",
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Show all changes" })),
    );
    expect(toggles().every((t) => t.getAttribute("aria-expanded") === "true")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Hide all changes" }));
    expect(toggles().every((t) => t.getAttribute("aria-expanded") === "false")).toBe(true);
  });

  it("names a committer who is not the author, a merge, and a root commit", async () => {
    await show({
      ...DETAIL,
      committer: "Bo <bo@example.com>",
      parents: [PARENT, "ccc3333000000000000000000000000000000000"],
    });
    expect(screen.getByText("Committer")).toBeInTheDocument();
    expect(screen.getByText(/Bo <bo@example\.com>/)).toBeInTheDocument();
    expect(screen.getByText("Parents")).toBeInTheDocument();
    expect(
      screen.getByText(
        "More than one parent (a merge or a stash): the files are against the first.",
      ),
    ).toBeVisible();
  });

  it("a root commit has no parent", async () => {
    await show({ ...DETAIL, parents: [] });
    expect(screen.getByText("None: the first commit")).toBeInTheDocument();
  });

  it("says when the commit is not found, cannot be read, or a change cannot be read", async () => {
    await show({ kind: "notFound" });
    expect(screen.getByRole("status")).toHaveTextContent(
      "The commit bbb2222 is not in this repository",
    );
  });

  it("a failed read is an alert", async () => {
    await show(DETAIL, {
      gitCommit: vi.fn(async () =>
        Promise.reject({ kind: "unavailable", message: "Git log failed" }),
      ),
    });
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not read the commit bbb2222: Git log failed",
    );
  });

  it("a change that cannot be read says so in its place", async () => {
    await show(DETAIL, {
      gitCommitDiff: vi.fn(async () =>
        Promise.reject({ kind: "unavailable", message: "git diff-tree failed: x" }),
      ),
    });
    expect(screen.getAllByRole("alert")[0]).toHaveTextContent(
      "Could not show the change: git diff-tree failed: x",
    );
  });

  it("a commit not found is looked for again when Git changes", async () => {
    let listener: () => void = () => undefined;
    const gitCommit = vi
      .fn<CommitViewServices["gitCommit"]>()
      .mockResolvedValueOnce({ kind: "notFound" })
      .mockResolvedValue(DETAIL);
    await show(DETAIL, {
      gitCommit,
      gitChanges: (_id, l) => {
        listener = l;
        return () => undefined;
      },
    });
    expect(screen.getByRole("status")).toHaveTextContent("not in this repository");
    await act(async () => listener());
    expect(screen.getByRole("heading", { name: "Add the thing" })).toBeInTheDocument();
  });
});
