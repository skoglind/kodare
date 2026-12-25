import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { changeStarts, DiffView, diffRows, lineClasses } from "./DiffView";

/** A link that became a file: two parts, each with a header. */
const LINK_TO_FILE = [
  "diff --git a/f b/f",
  "deleted file mode 120000",
  "index 1de5659..0000000",
  "--- a/f",
  "+++ /dev/null",
  "@@ -1 +0,0 @@",
  "-target",
  "\\ No newline at end of file",
  "diff --git a/f b/f",
  "new file mode 100644",
  "index 0000000..814f4a4",
  "--- /dev/null",
  "+++ b/f",
  "@@ -0,0 +1,2 @@",
  "+one",
  "+++ two",
].join("\n");

const code = (l: Element) =>
  [...l.childNodes]
    .filter((n) => n.nodeType === Node.TEXT_NODE)
    .map((n) => n.textContent)
    .join("")
    .replace(/\n$/, "");

const line = (pre: HTMLElement, text: string) =>
  [...pre.querySelectorAll<HTMLElement>(".diff__line")].find((l) => code(l) === text)!;

describe("the menu of a diff's line", () => {
  const showMenu = async (text: string) => {
    const services = { copy: vi.fn(async () => undefined), notify: vi.fn(), comment: vi.fn() };
    const { container } = render(
      <DiffView
        projectId="p1"
        tabKey="u1"
        path="src/f.ts"
        version=""
        dirty={false}
        gitDiff={async () => ({
          kind: "diff",
          text,
          untracked: false,
          truncated: false,
          staged: false,
          unstaged: true,
        })}
        {...services}
      />,
    );
    await act(async () => undefined);
    const pre = container.querySelector<HTMLElement>('[aria-label^="Changes in "]')!;
    return { pre, ...services };
  };
  const choose = (name: string) =>
    act(async () => fireEvent.click(screen.getByRole("menuitem", { name })));
  /** From the start of one line's text to the end of another's. */
  const select = (from: HTMLElement, to: HTMLElement) => {
    const [a, b] = [from.childNodes[1]!, to.childNodes[1]!];
    window.getSelection()!.setBaseAndExtent(a, 0, b, b.textContent!.length);
  };
  afterEach(() => window.getSelection()?.removeAllRanges());
  const COMMENT = "Comment for Claude Code…";

  it("after a header that is left out a comment and a copy still name the right line", async () => {
    const { pre, comment, copy } = await showMenu(LINK_TO_FILE);
    fireEvent.contextMenu(line(pre, "+++ two"));
    await choose(COMMENT);
    expect(comment).toHaveBeenLastCalledWith(
      "p1",
      expect.objectContaining({ line: 2, change: "added", content: "++ two" }),
    );
    select(line(pre, "-target"), line(pre, "+one"));
    fireEvent.contextMenu(line(pre, "+one"));
    await choose("Copy");
    const copied = (copy.mock.calls as unknown[][]).at(-1)![0] as string;
    expect(copied).toContain("new file mode 100644");
    expect(copied).not.toMatch(/diff --git|index |--- |\/dev\/null/);
  });
});

describe("diffRows", () => {
  type Row = [line: string, old: number | null, now: number | null, target: number];
  it.each<[string, Row[], number[]]>([
    [
      "several hunks",
      [
        ["@@ -10,3 +12,2 @@ fn x", null, null, 12],
        [" a", 10, 12, 12],
        ["-b", 11, null, 13],
        [" c", 12, 13, 13],
        ["@@ -20,0 +21,1 @@", null, null, 21],
        ["+d", null, 21, 21],
        ["@@ -30,2 +30,0 @@", null, null, 31],
        ["-e", 30, null, 31],
        ["-f", 31, null, 31],
      ],
      [2, 5, 7],
    ],
    [
      "a deleted file",
      [
        ["@@ -1,2 +0,0 @@", null, null, 1],
        ["-a", 1, null, 1],
        ["-b", 2, null, 1],
      ],
      [1],
    ],
  ])("%s: numbers the lines and points each at a line of the file", (_, want, starts) => {
    const rows = diffRows(want.map(([text]) => text));
    expect(rows.map((r) => [r.old, r.new, r.target])).toEqual(want.map((w) => w.slice(1)));
    expect(changeStarts(rows)).toEqual(starts);
  });
});

describe("lineClasses", () => {
  it.each<[string, [kind: string, line: string][]]>([
    [
      "content that looks like a file header",
      [
        ["file", "diff --git a/q.sql b/q.sql"],
        ["file", "index 1111111..2222222 100644"],
        ["file", "--- a/q.sql"],
        ["file", "+++ b/q.sql"],
        ["hunk", "@@ -1,3 +1,3 @@"],
        ["ctx", " select 1;"],
        ["del", "--- a comment"],
        ["add", "+++i;"],
        ["ctx", " end"],
      ],
    ],
    [
      "a second file after a hunk of one line without a line break",
      [
        ["file", "diff --git a/a b/a"],
        ["file", "--- a/a"],
        ["file", "+++ b/a"],
        ["hunk", "@@ -1 +1 @@"],
        ["del", "-old"],
        ["meta", "\\ No newline at end of file"],
        ["add", "+new"],
        ["meta", "\\ No newline at end of file"],
        ["file", "diff --git a/b b/b"],
        ["meta", "new file mode 100644"],
        ["file", "--- /dev/null"],
        ["file", "+++ b/b"],
        ["hunk", "@@ -0,0 +1,2 @@"],
        ["add", "+-- added"],
        ["add", "+++ added"],
      ],
    ],
    [
      "a rename",
      [
        ["file", "diff --git a/old b/new"],
        ["meta", "similarity index 100%"],
        ["meta", "rename from old"],
        ["meta", "rename to new"],
      ],
    ],
    [
      "a merge's combined diff",
      [
        ["file", "diff --cc list.md"],
        ["file", "index 1111111,2222222..3333333"],
        ["file", "--- a/list.md"],
        ["file", "+++ b/list.md"],
        ["ctx", "@@@ -1,2 -1,2 +1,2 @@@"],
        ["ctx", "  # List"],
        ["ctx", "--- old item"],
        ["ctx", "+++ new item"],
      ],
    ],
  ])("%s", (_, want) => {
    const kinds = lineClasses(want.map(([, text]) => text)).map(
      (c) => c.replace("diff__line", "").replace(" diff__line--", "") || "ctx",
    );
    expect(kinds).toEqual(want.map(([kind]) => kind));
  });
});
