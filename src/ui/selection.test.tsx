// T-INV-13 — a clickable row whose text can be selected ignores the click that ends a drag-selection inside it.
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearSelection, mouseClick, selectText } from "../test/selection";
import { selectableRow, selectionInside } from "./selection";

afterEach(clearSelection);

function rows(onA: () => void, onB: () => void) {
  render(
    <div className="selectable">
      <button type="button" {...selectableRow(onA)}>
        Row A text
      </button>
      <button type="button" {...selectableRow(onB)}>
        Row B text
      </button>
    </div>,
  );
  return {
    a: screen.getByRole("button", { name: "Row A text" }),
    b: screen.getByRole("button", { name: "Row B text" }),
  };
}

/** A file of the repository as text (node:fs, which the app's types do not know; vitest drops CSS). */
const readText = async (path: string): Promise<string> => {
  const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
    readFileSync(p: string, enc: string): string;
  };
  return fs.readFileSync(path, "utf8");
};

describe("the .selectable rules (base.css; jsdom computes no styles)", () => {
  it("the body is not selectable; a .selectable surface is, its buttons and tabs not, a marked row again", async () => {
    const css = (await readText("src/styles/base.css")).replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (selector: string) =>
      new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(
        css,
      )?.[2] ?? "";
    expect(rule("body")).toContain("user-select: none;");
    expect(rule(".selectable")).toContain("-webkit-user-select: text;");
    expect(rule(".selectable")).toContain("\n  user-select: text;");
    expect(rule('.selectable :is(button, [role="tab"], .cm-gutters)')).toContain(
      "\n  user-select: none;",
    );
    expect(rule(".selectable [data-selectable-row]")).toContain("\n  user-select: text;");
    // The row's rule comes after the buttons' one (same specificity: the later wins).
    expect(css.indexOf(".selectable [data-selectable-row]")).toBeGreaterThan(
      css.indexOf(".selectable :is(button"),
    );
  });
});

describe("selectableRow", () => {
  it("marks the row so its text can be selected (base.css: .selectable [data-selectable-row])", () => {
    const { a } = rows(vi.fn(), vi.fn());
    expect(a).toHaveAttribute("data-selectable-row");
    expect(a.closest(".selectable")).not.toBeNull();
  });

  it("a mouse click without a selection activates the row", () => {
    const onA = vi.fn();
    const { a } = rows(onA, vi.fn());
    mouseClick(a);
    expect(onA).toHaveBeenCalledTimes(1);
  });

  it("the click that ends a drag-selection inside the row is ignored, and the selection stays", () => {
    const onA = vi.fn();
    const { a } = rows(onA, vi.fn());
    selectText(a.firstChild!);
    mouseClick(a);
    expect(onA).not.toHaveBeenCalled();
    expect(window.getSelection()!.toString()).toBe("Row A text");
  });

  it("a selection elsewhere does not stop another row's click", () => {
    const onB = vi.fn();
    const { a, b } = rows(vi.fn(), onB);
    selectText(a.firstChild!);
    mouseClick(b);
    expect(onB).toHaveBeenCalledTimes(1);
  });

  it("Enter / Space (a click with detail 0) activates the row even with text selected in it", () => {
    const onA = vi.fn();
    const { a } = rows(onA, vi.fn());
    selectText(a.firstChild!);
    fireEvent.click(a);
    expect(onA).toHaveBeenCalledTimes(1);
  });

  it("selectionInside: a collapsed selection is none", () => {
    const { a } = rows(vi.fn(), vi.fn());
    const selection = selectText(a.firstChild!);
    expect(selectionInside(a)).toBe(true);
    selection.collapseToStart();
    expect(selectionInside(a)).toBe(false);
  });
});
