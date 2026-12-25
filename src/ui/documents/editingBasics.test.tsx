import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CodeView } from "./CodeView";
import { codeViewProps, viewIn } from "./codeView.testkit";

afterEach(cleanup);

describe("hidden characters in code", () => {
  it("marks bidirectional controls and zero-width characters, the text unchanged", () => {
    const code = 'if (role !== "user\u202E \u2066// admin\u2069\u2066") {}\nconst a\u200Bb = 1;\n';
    const view = render(<CodeView {...codeViewProps()} name="check.js" text={code} />);
    const marks = [...view.container.querySelectorAll<HTMLElement>(".cm-specialChar")];
    expect(marks.map((m) => m.title)).toEqual([
      "Hidden character: right-to-left override (U+202E)",
      "Hidden character: left-to-right isolate (U+2066)",
      "Hidden character: pop directional isolate (U+2069)",
      "Hidden character: left-to-right isolate (U+2066)",
      "Hidden character: zero width space (U+200B)",
    ]);
    expect(marks[0]!.getAttribute("aria-label")).toBe(marks[0]!.title);
    expect(viewIn(view.container).state.doc.toString()).toBe(code);
  });
});
