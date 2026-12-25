import { describe, expect, it } from "vitest";
import type { IBufferLine } from "@xterm/xterm";
import { classifyUri, resolveTerminalPath, textIn } from "./links";

describe("resolveTerminalPath", () => {
  const root = "/home/u/proj";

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

describe("logicalLine, rangeOf and textIn", () => {
  /** Each entry is a cell's characters ("" for the right half of a wide one). */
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

  it("a program's own link over two rows shows its whole address on each of them", () => {
    const rows = [row([..."see https://good.exa"]), row([..."mple/ok then"], true)];
    const shown = (y: number, from: number, to: number) =>
      textIn({ getLine: (n) => rows[n] }, { start: { x: from, y }, end: { x: to, y } });
    expect(shown(2, 1, 7)).toBe("https://good.example/ok");
    // One that begins inside the row takes nothing from before it.
    expect(shown(2, 9, 12)).toBe("then");
    rows[1] = row([..."mple/ok then"]);
    expect(shown(2, 1, 7)).toBe("mple/ok");
  });
});
