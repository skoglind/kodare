import { describe, expect, it } from "vitest";
import { stepZoom, zoomKeyOf, ZOOM_MAX, ZOOM_MIN } from "./zoom";

const key = (
  k: string,
  mods: Partial<{ ctrlKey: boolean; altKey: boolean; metaKey: boolean }> = {},
) => zoomKeyOf({ key: k, ctrlKey: false, altKey: false, metaKey: false, ...mods });

describe("page-view zoom (T-INV-67, DOC-24, DOC-25)", () => {
  it("steps by 1.25 in whole per cent, within the limits", () => {
    expect(stepZoom(1, 1)).toBe(1.25);
    expect(stepZoom(1, -1)).toBe(0.8);
    expect(stepZoom(0.3, -1)).toBe(ZOOM_MIN);
    expect(stepZoom(5.5, 1)).toBe(ZOOM_MAX);
  });

  it("plain + / = / - step and 0 fits; with Ctrl, Alt or Meta they are the app's", () => {
    expect([key("+"), key("="), key("-"), key("0"), key("a")]).toEqual([1, 1, -1, "fit", null]);
    expect(key("+", { ctrlKey: true })).toBeNull();
    expect(key("-", { altKey: true })).toBeNull();
    expect(key("0", { metaKey: true })).toBeNull();
  });
});
