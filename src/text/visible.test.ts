import { expect, it } from "vitest";
import cases from "./hidden.cases.json";
import { HIDDEN, visible } from "./visible";

// Rust passes the same table: src-tauri/crates/kodare-core/src/text.rs.
it.each(cases.shown)("$name", ({ in: text, out }) => expect(visible(text)).toBe(out));

it("hides exactly the characters of the table", () => {
  const ranges = cases.hidden.map((r) => r.split("-").map((hex) => parseInt(hex, 16)));
  const listed = (c: number) => ranges.some(([from, to = from]) => c >= from! && c <= to!);
  const hidden = new RegExp(HIDDEN, "u");
  const wrong: string[] = [];
  for (let c = 0; c <= 0x10ffff; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    // Before a letter that a joiner can join.
    if (hidden.test(`${String.fromCodePoint(c)}م`) !== listed(c)) wrong.push(c.toString(16));
  }
  expect(wrong).toEqual([]);
});
