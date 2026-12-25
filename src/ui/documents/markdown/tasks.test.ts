import { describe, expect, it } from "vitest";
import { toggleTask } from "./tasks";

describe("toggleTask", () => {
  it("toggles the marker on the given line only", () => {
    const text = "# T\n\n- [ ] one\n- [x] two\n  * [X] nested\n1. [ ] numbered\n> - [ ] quoted\n";
    expect(toggleTask(text, 2)).toBe(text.replace("- [ ] one", "- [x] one"));
    expect(toggleTask(text, 3)).toBe(text.replace("- [x] two", "- [ ] two"));
    expect(toggleTask(text, 4)).toBe(text.replace("* [X] nested", "* [ ] nested"));
    expect(toggleTask(text, 5)).toBe(text.replace("1. [ ] numbered", "1. [x] numbered"));
    expect(toggleTask(text, 6)).toBe(text.replace("> - [ ] quoted", "> - [x] quoted"));
  });

  it("counts a lone CR as a line end, as the preview does", () => {
    expect(toggleTask("a\r- [ ] x\n- [ ] y", 1)).toBe("a\r- [x] x\n- [ ] y");
    expect(toggleTask("a\r- [ ] x\n- [ ] y", 2)).toBe("a\r- [ ] x\n- [x] y");
  });

  it("answers null where there is no task, and keeps CRLF line ends", () => {
    expect(toggleTask("plain [ ] text\n", 0)).toBeNull();
    expect(toggleTask("- [ ] a\n", 5)).toBeNull();
    expect(toggleTask("x\r\n- [ ] a\r\n", 1)).toBe("x\r\n- [x] a\r\n");
  });
});
