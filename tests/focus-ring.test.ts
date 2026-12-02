// @vitest-environment node
// One keyboard focus ring (T-INV-46; UX-19, WA-36, WB-38; D-270): base.css draws a 2 px --focus-ring outline on
// every :focus-visible, at zero specificity. A component may change the offset; a rule that sets `outline` itself
// replaces the ring, so each one is listed here with why — a new one fails until it is reviewed and added.
import { describe, expect, it } from "vitest";
import { hasGlobalRing, outlineRules, readText, STYLE_SHEETS } from "../src/test/focusRing";

/** The rules that set their own outline, by selector: what shows the focus there instead. */
const EXCEPTIONS: Record<string, string> = {
  // Text fields: a thin accent outline on any focus (also a click), with the border in the accent colour.
  ".terminal-find__field:focus": "a text field's accent border",
  ".search-field__input:focus": "a text field's accent border",
  ".decision-history__search:focus": "a text field's accent border",
  ".quick-open__input:focus": "a text field's accent border",
  ".settings__keys:focus": "a text field's accent border",
  ".reply__text:focus": "a text field's accent border",
  // Containers whose current row is outlined instead (the keyboard's place in a list or tree).
  ".search-results__list:focus": "the selected row is outlined",
  ".search-results__list:focus .search-results__row--selected": "the row the keyboard is on",
  ".explorer__tree": "the row the keyboard is on is outlined",
  ".explorer__tree:focus .explorer__row--focus": "the row the keyboard is on",
  // Whole panes and documents that take the focus: a 1 px inset line, not a ring around a page.
  ".terminal": "an inset line (box-shadow) on :focus-visible",
  ".tree__rows:focus-visible": "a pane: 1 px inset line",
  ".documents__table:focus-visible": "a pane: 1 px inset line",
  ".md-preview__content": "a pane: 1 px inset line on :focus-visible",
  ".md-preview__content:focus-visible": "a pane: 1 px inset line",
  ".diff__text:focus": "a pane: the inset line of :focus-visible only",
  ".diff__text:focus-visible": "a pane: 1 px inset line",
  ".decision:focus": "a document focused to read, not a control",
  ".task-doc:focus": "a document focused to read, not a control",
  ".reply__preview:focus": "a preview focused to read, not a control",
  // A menu: its filled item is the keyboard's place; the menu box itself is not a control.
  ".menu": "the focused item is filled",
  ".menu__item:focus-visible": "the focused item is filled",
  // A splitter: drawn in the ring's colour, wider (shell.css).
  ".splitter:focus-visible": "the splitter is drawn in --focus-ring",
  // Not the focus: where a dragged file would land.
  ".explorer__row--drop-target": "a drop target's dashed line",
  ".explorer__tree--drop-target": "a drop target's dashed line",
};

describe("one focus ring (T-INV-46, D-270)", () => {
  it("base.css draws it on every :focus-visible", async () => {
    expect(hasGlobalRing(await readText("src/styles/base.css"))).toBe(true);
  });

  it("every rule that sets its own outline is a reviewed exception", async () => {
    const own = (
      await Promise.all(
        STYLE_SHEETS.map(async (f) =>
          outlineRules(await readText(f)).map((r) => ({ ...r, file: f })),
        ),
      )
    ).flat();
    const unknown = own.filter((r) => !(r.selector in EXCEPTIONS));
    expect(unknown).toEqual([]);
    // And no exception is left over from a rule that is gone.
    const stale = Object.keys(EXCEPTIONS).filter((s) => !own.some((r) => r.selector === s));
    expect(stale).toEqual([]);
  });
});
