import { expect, it } from "vitest";
import { treeStep, type TreeRow } from "./treeKeys";

const row = (depth: number, patch: Partial<TreeRow> = {}): TreeRow => ({
  depth,
  expandable: false,
  expanded: false,
  ...patch,
});
const open = { expandable: true, expanded: true };

/** `docs`, open, with `notes` in it, closed; then `src`, closed. */
const NAMES = ["docs", "notes", "src"];
const CLOSED = { expandable: true };
it.each([
  ["docs", "ArrowDown", "select notes"],
  ["src", "ArrowDown", null],
  ["notes", "ArrowUp", "select docs"],
  ["src", "Home", "select docs"],
  ["docs", "End", "select src"],
  ["docs", "PageDown", "select src"],
  ["src", "PageUp", "select docs"],
  ["docs", "ArrowRight", "select notes"],
  ["notes", "ArrowRight", "expand notes"],
  ["notes", "ArrowLeft", "select docs"],
  ["docs", "ArrowLeft", "collapse docs"],
  ["notes", "Enter", "expand notes"],
  ["docs", "Enter", "collapse docs"],
])("on %s, %s: %s", (from, key, does) => {
  const rows = [row(0, open), row(1, CLOSED), row(0, CLOSED)];
  const s = treeStep(rows, NAMES.indexOf(from), key, 2);
  expect(s && `${s.kind} ${NAMES[s.at]}`).toBe(does);
});
