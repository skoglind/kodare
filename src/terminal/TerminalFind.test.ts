// T-INV-58 — the terminal find bar's status text, its first text and its match colours (UX-09).
import { afterEach, describe, expect, it } from "vitest";
import { HIGHLIGHT_LIMIT, matchDecorations, resultStatus } from "./TerminalFind";
import { findSeed } from "./TerminalPane";

describe("resultStatus", () => {
  it("counts the matches and names the current one", () => {
    expect(resultStatus({ resultIndex: 0, resultCount: 0 }, "")).toBe("");
    expect(resultStatus({ resultIndex: -1, resultCount: 0 }, "x")).toBe("No matches");
    expect(resultStatus({ resultIndex: 2, resultCount: 7 }, "x")).toBe("3 of 7");
    expect(resultStatus({ resultIndex: -1, resultCount: 1 }, "x")).toBe("1 match");
    expect(resultStatus({ resultIndex: -1, resultCount: 3 }, "x")).toBe("3 matches");
    expect(resultStatus({ resultIndex: 5, resultCount: HIGHLIGHT_LIMIT }, "x")).toBe(
      "1000+ matches",
    );
  });
});

describe("findSeed", () => {
  it("starts with the selection when it is one short line", () => {
    expect(findSeed("")).toBe("");
    expect(findSeed("error TS2322")).toBe("error TS2322");
    expect(findSeed("two\nlines")).toBe("");
    expect(findSeed("x".repeat(201))).toBe("");
  });
});

describe("matchDecorations", () => {
  afterEach(() => {
    document.documentElement.style.removeProperty("--terminal-match");
    document.documentElement.style.removeProperty("--terminal-match-active");
  });

  it("takes the match colours from the theme tokens, and none without them", () => {
    expect(matchDecorations()).toBeUndefined();
    document.documentElement.style.setProperty("--terminal-match", "#111111");
    document.documentElement.style.setProperty("--terminal-match-active", "#222222");
    expect(matchDecorations()).toEqual({
      matchBackground: "#111111",
      matchOverviewRuler: "#111111",
      activeMatchBackground: "#222222",
      activeMatchColorOverviewRuler: "#222222",
    });
  });
});
