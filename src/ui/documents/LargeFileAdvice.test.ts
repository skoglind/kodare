import { describe, expect, it } from "vitest";
import { pagerCommand } from "./LargeFileAdvice";

describe("large file advice", () => {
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
});
