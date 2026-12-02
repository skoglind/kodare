// T-INV-58 — links in terminal output: what counts as a web address or a path, where a path points inside the
// project, the OSC 8 gate, and the cell ranges of wrapped and wide text (UX-09, D-198).
import { describe, expect, it } from "vitest";
import type { IBufferLine } from "@xterm/xterm";
import {
  classifyUri,
  findPaths,
  findUrls,
  followsLink,
  logicalLine,
  rangeOf,
  resolveTerminalPath,
} from "./links";

describe("findUrls", () => {
  it("finds http, https and mailto addresses without the sentence's punctuation", () => {
    const text = "See https://example.com/a?b=1. Or (http://x.org/wiki/Foo_(bar)), mailto:me@x.se!";
    expect(findUrls(text).map((u) => u.text)).toEqual([
      "https://example.com/a?b=1",
      "http://x.org/wiki/Foo_(bar)",
      "mailto:me@x.se",
    ]);
    const [first] = findUrls(text);
    expect(text.slice(first!.start, first!.end)).toBe(first!.text);
  });

  it("ignores other schemes and bare schemes", () => {
    expect(findUrls("javascript:alert(1) file:///etc/passwd ftp://x https:// ")).toEqual([]);
  });
});

describe("findPaths", () => {
  const paths = (text: string) =>
    findPaths(text).map(({ path, line, column }) => ({ path, line, column }));

  it("reads compiler and grep positions", () => {
    expect(paths("src/main.ts:12:3 - error; lib.rs:7: warning; a/b.tsx(4,9): x; ./run.sh")).toEqual(
      [
        { path: "src/main.ts", line: 12, column: 3 },
        { path: "lib.rs", line: 7, column: null },
        { path: "a/b.tsx", line: 4, column: 9 },
        { path: "./run.sh", line: null, column: null },
      ],
    );
  });

  it("takes absolute paths, file:// addresses and names with an extension; not words, numbers or web addresses", () => {
    expect(paths("/home/u/p/x.md file:///home/u/p/y.md README.md")).toEqual([
      { path: "/home/u/p/x.md", line: null, column: null },
      { path: "file:///home/u/p/y.md", line: null, column: null },
      { path: "README.md", line: null, column: null },
    ]);
    expect(paths("hello world 1.2.3 v2.0 https://x.org/a.js -- ... //")).toEqual([]);
  });

  it("strips quotes and trailing punctuation", () => {
    expect(paths(`'src/a.ts', "b/c.rs".`)).toEqual([
      { path: "src/a.ts", line: null, column: null },
      { path: "b/c.rs", line: null, column: null },
    ]);
  });
});

describe("resolveTerminalPath", () => {
  const root = "/home/u/proj";

  it("resolves relative paths against the shell's directory, absolute ones under the root", () => {
    expect(resolveTerminalPath(root, "src", "main.ts")).toBe("src/main.ts");
    expect(resolveTerminalPath(root, "src", "../README.md")).toBe("README.md");
    expect(resolveTerminalPath(root, ".", "./a/b.rs")).toBe("a/b.rs");
    expect(resolveTerminalPath(root, null, "a.rs")).toBe("a.rs");
    expect(resolveTerminalPath(root, "src", "/home/u/proj/docs/x.md")).toBe("docs/x.md");
    expect(resolveTerminalPath(root, null, "file:///home/u/proj/a%20b.md")).toBe("a b.md");
    expect(resolveTerminalPath(`${root}/`, null, "/home/u/proj/c.md")).toBe("c.md");
  });

  it("refuses anything outside the project", () => {
    expect(resolveTerminalPath(root, ".", "../other/x.md")).toBeNull();
    expect(resolveTerminalPath(root, "src", "../../x.md")).toBeNull();
    expect(resolveTerminalPath(root, ".", "/etc/passwd")).toBeNull();
    expect(resolveTerminalPath(root, ".", "/home/u/project2/x.md")).toBeNull();
    expect(resolveTerminalPath(root, ".", "~/x.md")).toBeNull();
    expect(resolveTerminalPath(root, ".", "file://host/home/u/proj/x.md")).toBeNull();
    expect(resolveTerminalPath(root, ".", "/home/u/proj")).toBeNull();
    expect(resolveTerminalPath(undefined, ".", "x.md")).toBeNull();
  });
});

describe("classifyUri (OSC 8, the document-link gate)", () => {
  it("lets web addresses and project files through, and nothing else", () => {
    expect(classifyUri("/p", "https://x.org/")).toEqual({ kind: "url", url: "https://x.org/" });
    expect(classifyUri("/p", "mailto:a@b.se")).toEqual({ kind: "url", url: "mailto:a@b.se" });
    expect(classifyUri("/p", "file:///p/a.md")).toEqual({
      kind: "file",
      path: "a.md",
      line: null,
      column: null,
    });
    for (const uri of ["javascript:alert(1)", "data:text/html,x", "file:///etc/passwd", "ssh://h"])
      expect(classifyUri("/p", uri).kind).toBe("blocked");
  });
});

describe("followsLink", () => {
  it("needs Ctrl (or Cmd) and the primary button", () => {
    expect(followsLink({ ctrlKey: true, metaKey: false, button: 0 })).toBe(true);
    expect(followsLink({ ctrlKey: false, metaKey: true, button: 0 })).toBe(true);
    expect(followsLink({ ctrlKey: false, metaKey: false, button: 0 })).toBe(false);
    expect(followsLink({ ctrlKey: true, metaKey: false, button: 1 })).toBe(false);
  });
});

describe("logicalLine and rangeOf", () => {
  /** A row of cells: each entry is a cell's characters ("" for the right half of a wide one, width 0). */
  const row = (cells: string[], wrapped = false) =>
    ({
      isWrapped: wrapped,
      length: cells.length,
      getCell: (x: number) =>
        x < cells.length
          ? {
              getChars: () => cells[x]!,
              getWidth: () => (cells[x] === "" ? 0 : cells[x + 1] === "" ? 2 : 1),
            }
          : undefined,
    }) as unknown as IBufferLine;

  it("joins wrapped rows, so an address across them is one link with a two-row range", () => {
    const rows = [row([..."xx https://exa"]), row([..."mple.com/ok   "], true), row([..."next"])];
    const buffer = { getLine: (y: number) => rows[y] };
    const line = logicalLine(buffer, 1);
    expect(line.first).toBe(0);
    expect(line.text.trimEnd()).toBe("xx https://example.com/ok");
    const [u] = findUrls(line.text);
    expect(rangeOf(line, u!.start, u!.end)).toEqual({
      start: { x: 4, y: 1 },
      end: { x: 11, y: 2 },
    });
  });

  it("maps text to cells around wide characters", () => {
    const rows = [row(["日", "", " ", ..."a.md"])];
    const line = logicalLine({ getLine: (y: number) => rows[y] }, 0);
    expect(line.text).toBe("日 a.md");
    const [p] = findPaths(line.text);
    expect(rangeOf(line, p!.start, p!.end)).toEqual({ start: { x: 4, y: 1 }, end: { x: 7, y: 1 } });
  });
});
