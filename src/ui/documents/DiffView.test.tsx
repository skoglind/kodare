// F14-12 — Diff mode: at most MAX_DIFF_LINES lines drawn (F-M13-S-08); T-INV-33 — read hunk by hunk, again when Git
// changes, a deleted file's change said so; T-INV-34 — line numbers, opening the file at a line, the keyboard, and
// All / Unstaged / Staged.
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { DiffScope, FileDiff } from "../../ipc/types";
import { changeStarts, DiffView, diffRows, lineClasses, MAX_DIFF_LINES } from "./DiffView";

const diffOf = (text: string, staged = false, unstaged = true): FileDiff => ({
  kind: "diff",
  text,
  untracked: false,
  truncated: false,
  staged,
  unstaged,
});

// Two changes in one hunk: line 2 replaced, a line added after line 4.
const TWO_CHANGES = [
  "diff --git a/f b/f",
  "--- a/f",
  "+++ b/f",
  "@@ -1,4 +1,5 @@",
  " one",
  "-two",
  "+TWO",
  " three",
  " four",
  "+five",
].join("\n");

/** A diff line's own text (without its line numbers). */
const code = (l: Element) =>
  [...l.childNodes]
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent)
    .join("")
    .replace(/\n$/, "");

const line = (pre: HTMLElement, text: string) =>
  [...pre.querySelectorAll<HTMLElement>(".diff__line")].find((l) => code(l) === text)!;

describe("DiffView", () => {
  // 20 000 lines of three elements each: about 5 s in jsdom on a busy machine (quick in WebKit), and more than the
  // 30 s it had when four jsdom files ran beside it at a load average above 30 (T-INV-70). A timeout, not a budget.
  it(
    "draws at most MAX_DIFF_LINES lines and says the change is cut",
    { timeout: 120_000 },
    async () => {
      const text = "+\n".repeat(MAX_DIFF_LINES + 500);
      const gitDiff = vi.fn(async () => ({
        kind: "diff" as const,
        text,
        untracked: true,
        truncated: false,
        staged: false,
        unstaged: false,
      }));
      const { container } = render(
        <DiffView projectId="p1" path="big.log" version="1" dirty={false} gitDiff={gitDiff} />,
      );
      await act(async () => undefined);
      // Plain queries: a query by text or label would read all 60 000 elements of jsdom.
      const pre = container.querySelector('[aria-label="Changes in big.log"]')!;
      expect(pre.children).toHaveLength(MAX_DIFF_LINES);
      expect(container.querySelector(".documents__note")).toHaveTextContent(
        /the first 20,000 are shown/,
      );
    },
  );

  it("reads the change again when Git changes: committed, it says there is none (T-INV-33, WA-03)", async () => {
    let listener: (() => void) | null = null;
    const gitChanges = vi.fn((_: string, l: () => void) => {
      listener = l;
      return () => {
        listener = null;
      };
    });
    const gitDiff = vi
      .fn<(projectId: string, path: string) => Promise<FileDiff>>()
      .mockResolvedValueOnce(diffOf("diff --git a/a b/a\n@@ -1 +1 @@\n-x\n+y\n"))
      .mockResolvedValueOnce(diffOf(""));
    const { unmount } = render(
      <DiffView
        projectId="p1"
        path="a"
        version="1"
        dirty={false}
        gitDiff={gitDiff}
        gitChanges={gitChanges}
      />,
    );
    await act(async () => undefined);
    expect(screen.getByLabelText("Changes in a")).toHaveTextContent("+y");
    await act(async () => listener!());
    expect(gitDiff).toHaveBeenCalledTimes(2);
    expect(screen.getByText("No uncommitted changes.")).toBeInTheDocument();
    unmount();
    expect(listener).toBeNull();
  });

  it("says a deleted file's change is its last committed content", async () => {
    const gitDiff = vi.fn(async () =>
      diffOf(
        "diff --git a/gone b/gone\ndeleted file mode 100644\n--- a/gone\n+++ /dev/null\n@@ -1 +0,0 @@\n-bye\n",
      ),
    );
    render(<DiffView projectId="p1" path="gone" version="" dirty={false} gitDiff={gitDiff} />);
    await act(async () => undefined);
    expect(screen.getByText(/The file was deleted/)).toBeInTheDocument();
    expect(line(screen.getByLabelText("Changes in gone"), "-bye")).toHaveClass("diff__line--del");
  });

  it("shows the old and new line numbers of each line (T-INV-34, WA-05)", async () => {
    const gitDiff = vi.fn(async () => diffOf(TWO_CHANGES));
    render(<DiffView projectId="p1" path="f" version="" dirty={false} gitDiff={gitDiff} />);
    await act(async () => undefined);
    const pre = screen.getByLabelText("Changes in f");
    // Two columns, right-aligned, at least three digits wide.
    const numbers = (text: string) => line(pre, text).querySelector(".diff__gutter")!.textContent;
    expect(numbers(" one")).toBe("  1   1");
    expect(numbers("-two")).toBe("  2    ");
    expect(numbers("+TWO")).toBe("      2");
    expect(numbers(" four")).toBe("  4   4");
    expect(numbers("+five")).toBe("      5");
    expect(numbers("--- a/f")).toBe("       ");
    expect(screen.getByText("2 changes")).toBeInTheDocument();
  });

  it("opens the file at a line: a click on its number, a double click, Enter on the current line", async () => {
    const onOpenLine = vi.fn();
    const gitDiff = vi.fn(async () => diffOf(TWO_CHANGES));
    render(
      <DiffView
        projectId="p1"
        path="f"
        version=""
        dirty={false}
        gitDiff={gitDiff}
        onOpenLine={onOpenLine}
      />,
    );
    await act(async () => undefined);
    const pre = screen.getByLabelText("Changes in f");
    fireEvent.click(line(pre, "+five").querySelector(".diff__gutter")!);
    expect(onOpenLine).toHaveBeenLastCalledWith(5);
    // A removed line opens where it was; the hunk header the hunk's first line.
    fireEvent.doubleClick(line(pre, "-two"));
    expect(onOpenLine).toHaveBeenLastCalledWith(2);
    fireEvent.doubleClick(line(pre, "@@ -1,4 +1,5 @@"));
    expect(onOpenLine).toHaveBeenLastCalledWith(1);
    // File headers open nothing.
    onOpenLine.mockClear();
    fireEvent.doubleClick(line(pre, "+++ b/f"));
    expect(line(pre, "+++ b/f").querySelector(".diff__gutter--opens")).toBeNull();
    expect(onOpenLine).not.toHaveBeenCalled();
    // The keyboard: the clicked line is the current one, N / P move by change, the arrows by line, Enter opens.
    act(() => pre.focus());
    const current = () =>
      code(document.getElementById(pre.getAttribute("aria-activedescendant")!)!);
    expect(current()).toBe("+five");
    fireEvent.keyDown(pre, { key: "p" });
    expect(current()).toBe("-two");
    fireEvent.keyDown(pre, { key: "n" });
    expect(current()).toBe("+five");
    fireEvent.keyDown(pre, { key: "p" });
    expect(current()).toBe("-two");
    fireEvent.keyDown(pre, { key: "ArrowDown" });
    expect(current()).toBe("+TWO");
    expect(line(pre, "+TWO")).toHaveAttribute("aria-selected", "true");
    expect(line(pre, "+TWO")).toHaveClass("diff__line--current");
    fireEvent.keyDown(pre, { key: "Enter" });
    expect(onOpenLine).toHaveBeenLastCalledWith(2);
    // The bar does the same.
    fireEvent.click(screen.getByRole("button", { name: "Next change" }));
    expect(current()).toBe("+five");
    fireEvent.click(screen.getByRole("button", { name: "Open at line 5" }));
    expect(onOpenLine).toHaveBeenLastCalledWith(5);
    fireEvent.click(screen.getByRole("button", { name: "Previous change" }));
    expect(current()).toBe("-two");
    fireEvent.keyDown(pre, { key: "End" });
    expect(current()).toBe("+five");
    fireEvent.keyDown(pre, { key: "Home" });
    expect(current()).toBe("diff --git a/f b/f");
    expect(screen.getByRole("button", { name: "Open at line" })).toBeDisabled();
  });

  it("without a way to open, lines open nothing and the bar has no Open button", async () => {
    const gitDiff = vi.fn(async () => diffOf(TWO_CHANGES));
    render(<DiffView projectId="p1" path="f" version="" dirty={false} gitDiff={gitDiff} />);
    await act(async () => undefined);
    const pre = screen.getByLabelText("Changes in f");
    expect(pre.querySelector(".diff__gutter--opens")).toBeNull();
    expect(screen.queryByRole("button", { name: /Open at line/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Next change" })).toBeInTheDocument();
    // Focus with no current line lands on the first change.
    expect(pre).not.toHaveAttribute("aria-activedescendant");
    act(() => pre.focus());
    expect(document.getElementById(pre.getAttribute("aria-activedescendant")!)).toBe(
      line(pre, "-two"),
    );
  });

  it("a file with staged and unstaged changes offers All / Unstaged / Staged (T-INV-34, WA-05, DOC-23)", async () => {
    const gitDiff = vi.fn(async (_p: string, _path: string, scope?: DiffScope) =>
      scope === "staged" ? diffOf("", true, true) : diffOf(TWO_CHANGES, true, true),
    );
    render(<DiffView projectId="p1" path="f" version="" dirty={false} gitDiff={gitDiff} />);
    await act(async () => undefined);
    expect(gitDiff).toHaveBeenLastCalledWith("p1", "f", "all");
    const group = screen.getByRole("group", { name: "Which changes" });
    expect([...group.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "All",
      "Unstaged",
      "Staged",
    ]);
    expect(screen.getByRole("button", { name: "All" })).toHaveAttribute("aria-pressed", "true");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Unstaged" })));
    expect(gitDiff).toHaveBeenLastCalledWith("p1", "f", "unstaged");
    expect(screen.getByRole("button", { name: "Unstaged" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Staged" })));
    expect(gitDiff).toHaveBeenLastCalledWith("p1", "f", "staged");
    expect(screen.getByText("No staged changes.")).toBeInTheDocument();
  });

  it("offers no choice while the change is one kind, says when all of it is staged, and falls back to All", async () => {
    let both = true;
    let listener: (() => void) | null = null;
    const gitDiff = vi.fn(async () => diffOf(TWO_CHANGES, true, both));
    render(
      <DiffView
        projectId="p1"
        path="f"
        version=""
        dirty={false}
        gitDiff={gitDiff}
        gitChanges={(_, l) => {
          listener = l;
          return () => undefined;
        }}
      />,
    );
    await act(async () => undefined);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Unstaged" })));
    expect(gitDiff).toHaveBeenLastCalledWith("p1", "f", "unstaged");
    // The unstaged part was staged too: one kind left, the choice goes and All is shown.
    both = false;
    await act(async () => listener!());
    await act(async () => undefined);
    expect(gitDiff).toHaveBeenLastCalledWith("p1", "f", "all");
    expect(screen.queryByRole("group", { name: "Which changes" })).toBeNull();
    expect(screen.getByText(/The whole change is staged/)).toBeInTheDocument();
  });
});

describe("diffRows (T-INV-34)", () => {
  it("numbers the lines from each hunk header and points each at a line of the file", () => {
    const rows = diffRows(
      [
        "@@ -10,3 +12,2 @@ fn x",
        " a",
        "-b",
        " c",
        "@@ -20,0 +21,1 @@",
        "+d",
        "@@ -30,2 +30,0 @@",
        "-e",
        "-f",
      ]
        .join("\n")
        .split("\n"),
    );
    expect(rows.map((r) => [r.old, r.new, r.target])).toEqual([
      [null, null, 12],
      [10, 12, 12],
      [11, null, 13],
      [12, 13, 13],
      [null, null, 21],
      [null, 21, 21],
      // A removal at the end: it opens the line after the place it was.
      [null, null, 31],
      [30, null, 31],
      [31, null, 31],
    ]);
    expect(changeStarts(rows)).toEqual([2, 5, 7]);
  });

  it("a deleted file's lines lead to line 1", () => {
    const rows = diffRows(["@@ -1,2 +0,0 @@", "-a", "-b"]);
    expect(rows.map((r) => r.target)).toEqual([1, 1, 1]);
    expect(rows.map((r) => r.old)).toEqual([null, 1, 2]);
  });
});

describe("lineClasses (T-INV-33, WA-03)", () => {
  const kinds = (text: string) =>
    lineClasses(text.split("\n")).map(
      (c) => c.replace("diff__line", "").replace(" diff__line--", "") || "ctx",
    );

  it("a removed `-- x` and an added `++i` inside a hunk are content, the file headers are not", () => {
    const text = [
      "diff --git a/q.sql b/q.sql",
      "index 1111111..2222222 100644",
      "--- a/q.sql",
      "+++ b/q.sql",
      "@@ -1,3 +1,3 @@",
      " select 1;",
      "--- a comment",
      "+++i;",
      " end",
    ].join("\n");
    expect(kinds(text)).toEqual([
      "meta",
      "meta",
      "file",
      "file",
      "hunk",
      "ctx",
      "del",
      "add",
      "ctx",
    ]);
  });

  it("counts each hunk's lines: a second file after the first, no-newline markers, a one-line hunk", () => {
    const text = [
      "diff --git a/a b/a",
      "--- a/a",
      "+++ b/a",
      "@@ -1 +1 @@",
      "-old",
      "\\ No newline at end of file",
      "+new",
      "\\ No newline at end of file",
      "diff --git a/b b/b",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/b",
      "@@ -0,0 +1,2 @@",
      "+-- added",
      "+++ added",
    ].join("\n");
    expect(kinds(text)).toEqual([
      "meta",
      "file",
      "file",
      "hunk",
      "del",
      "meta",
      "add",
      "meta",
      "meta",
      "meta",
      "file",
      "file",
      "hunk",
      "add",
      "add",
    ]);
  });

  it("a rename's header lines are meta", () => {
    const text = [
      "diff --git a/old b/new",
      "similarity index 100%",
      "rename from old",
      "rename to new",
    ].join("\n");
    expect(kinds(text)).toEqual(["meta", "meta", "meta", "meta"]);
  });
});
