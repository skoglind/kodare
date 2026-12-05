// The tool a file too large for Documents is better read with, and its pager command (TASK-000098, DEC-000049).
import { describe, expect, it } from "vitest";
import { adviceText, pagerCommand, toolFor } from "./LargeFileAdvice";

describe("large file advice (TASK-000098)", () => {
  it("quotes the name for the shell, and offers no command it cannot quote the same way everywhere", () => {
    expect(pagerCommand("huge.log")).toBe("less -- 'huge.log'");
    // `--`: a name starting with "-" is no option; `'` closes, escapes and reopens the quotes.
    expect(pagerCommand("-rf it's $(x).txt")).toBe("less -- '-rf it'\\''s $(x).txt'");
    expect(pagerCommand("räksmörgås.csv")).toBe("less -- 'räksmörgås.csv'");
    for (const name of [
      "a\nb.log",
      "a\rb",
      "tab\there",
      "bell\u0007",
      "del\u007f",
      "c1\u009b",
      "back\\slash",
    ])
      expect(pagerCommand(name)).toBeNull();
  });

  it("names a viewer for images and PDFs, a pager for anything else", () => {
    expect(toolFor("photo.PNG")).toBe("image");
    expect(toolFor("book.pdf")).toBe("pdf");
    expect(toolFor("data.csv")).toBe("pager");
    expect(adviceText("image", "photo.png", false)).toBe(
      "Open it in an image viewer from the file manager.",
    );
    expect(adviceText("pager", "a.log", true)).toBe(
      "To read all of it, use a pager in a terminal (less -- 'a.log' in its folder) or another program from the file manager.",
    );
    expect(adviceText("pager", "a\nb", false)).toBe(
      "To read it, use a pager in a terminal (such as less) or another program from the file manager.",
    );
  });
});
