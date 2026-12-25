import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { applyTheme, themeStore } from "../appearance";
import { CodeView } from "./CodeView";
import { codeViewProps, viewIn } from "./codeView.testkit";
import { placeOf } from "./editorPlace";

afterEach(() => {
  cleanup();
  applyTheme("dark", document.documentElement, themeStore);
});

describe("CodeView comes back to its place", () => {
  it("moves into a text that is shorter now, and folds nothing in another text", () => {
    const place = {
      sel: [90, 5, 2, 400] as [number, number, number, number],
      folds: [[1, 3]] as [number, number][],
      size: 99,
    };
    const view = render(<CodeView {...codeViewProps()} text={"ab\ncd"} place={place} />);
    expect(placeOf(viewIn(view.container).state)).toEqual({ sel: [2, 2, 2, 2] });
  });
});
