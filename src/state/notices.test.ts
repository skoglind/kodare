// T-INV-59 (UX-10): notice levels, the bound and repeated texts.
import { describe, expect, it } from "vitest";
import { addNotice, MAX_NOTICES, type Notice, type NoticeLevel } from "./notices";

const n = (id: number, text: string, level: NoticeLevel = "warning"): Notice => ({
  id,
  text,
  level,
});

describe("addNotice", () => {
  it("appends a new text with its level", () => {
    const list = addNotice([n(1, "a")], n(2, "b", "error"));
    expect(list).toEqual([n(1, "a"), n(2, "b", "error")]);
  });

  it("keeps a shown warning or error once; a higher level replaces a lower one's", () => {
    const shown = [n(1, "a"), n(2, "b", "error")];
    expect(addNotice(shown, n(3, "a"))).toBe(shown);
    expect(addNotice(shown, n(3, "b", "warning"))).toBe(shown);
    expect(addNotice(shown, n(3, "a", "info"))).toBe(shown);
    expect(addNotice(shown, n(3, "a", "error"))).toEqual([n(1, "a", "error"), n(2, "b", "error")]);
  });

  it("moves a repeated info notice to the end with a fresh id (its expiry starts again)", () => {
    const list = addNotice([n(1, "Copied x.", "info"), n(2, "b")], n(3, "Copied x.", "info"));
    expect(list).toEqual([n(2, "b"), n(3, "Copied x.", "info")]);
  });

  it(`keeps at most ${MAX_NOTICES}: the oldest of the lowest level goes first`, () => {
    let list: readonly Notice[] = [n(1, "e1", "error"), n(2, "i1", "info"), n(3, "w1")];
    for (let i = 4; i < 4 + MAX_NOTICES; i++) list = addNotice(list, n(i, `w${i}`));
    expect(list).toHaveLength(MAX_NOTICES);
    expect(list.map((x) => x.text)).not.toContain("i1");
    expect(list.map((x) => x.text)).not.toContain("w1");
    expect(list[0]).toEqual(n(1, "e1", "error"));
    expect(list.at(-1)?.text).toBe(`w${3 + MAX_NOTICES}`);
    // Only errors left to drop: the oldest error goes.
    let errors: readonly Notice[] = [];
    for (let i = 0; i <= MAX_NOTICES; i++) errors = addNotice(errors, n(i, `e${i}`, "error"));
    expect(errors.map((x) => x.text)).toEqual(
      Array.from({ length: MAX_NOTICES }, (_, i) => `e${i + 1}`),
    );
  });
});
