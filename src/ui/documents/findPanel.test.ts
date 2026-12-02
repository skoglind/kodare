// The find panel's match status (T-INV-18); the keys and the panel are tested through DocumentsPanel.test.tsx.
import { SearchQuery } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { MAX_COUNTED, matchStatus } from "./findPanel";

const state = (doc: string, anchor = 0, head = anchor) =>
  EditorState.create({ doc, selection: { anchor, head } });

describe("matchStatus (T-INV-18)", () => {
  it("says nothing for an empty query, counts matches and names the selected one", () => {
    expect(matchStatus(state("a a"), new SearchQuery({ search: "" }))).toBe("");
    expect(matchStatus(state("a b"), new SearchQuery({ search: "a" }))).toBe("1 match");
    expect(matchStatus(state("a b a"), new SearchQuery({ search: "a" }))).toBe("2 matches");
    expect(matchStatus(state("a b a", 4, 5), new SearchQuery({ search: "a" }))).toBe("2 of 2");
    expect(matchStatus(state("a"), new SearchQuery({ search: "z" }))).toBe("No matches");
    expect(matchStatus(state("a"), new SearchQuery({ search: "[", regexp: true }))).toBe(
      "Invalid regular expression",
    );
  });

  it("stops counting at the cap", () => {
    const doc = "x".repeat(MAX_COUNTED + 5);
    expect(matchStatus(state(doc), new SearchQuery({ search: "x" }))).toBe(
      `${MAX_COUNTED}+ matches`,
    );
  });
});
