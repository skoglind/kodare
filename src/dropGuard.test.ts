import { describe, expect, it } from "vitest";
import { installContextMenuGuard, installDropGuard } from "./dropGuard";

describe("drop guard (F-T-M4-12-01)", () => {
  it("cancels drops and dragovers nobody handled, so a dropped link never navigates the window", () => {
    const stop = installDropGuard(window);
    const drop = new Event("drop", { cancelable: true, bubbles: true });
    document.body.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    const over = new Event("dragover", { cancelable: true, bubbles: true });
    document.body.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    stop();
    const later = new Event("drop", { cancelable: true, bubbles: true });
    document.body.dispatchEvent(later);
    expect(later.defaultPrevented).toBe(false);
  });
});

describe("context menu guard (F14-01)", () => {
  it("no WebKit menu on tabs or empty panels; inputs and selected text keep it", () => {
    const stop = installContextMenuGuard(window);
    document.body.innerHTML = '<button>Files</button><input /><p id="p">some text</p>';
    const menu = (el: Element) => {
      const e = new MouseEvent("contextmenu", { cancelable: true, bubbles: true });
      el.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(menu(document.querySelector("button")!)).toBe(true);
    expect(menu(document.querySelector("input")!)).toBe(false);
    const p = document.getElementById("p")!;
    expect(menu(p)).toBe(true);
    window.getSelection()!.selectAllChildren(p);
    expect(menu(p)).toBe(false);
    stop();
    window.getSelection()!.removeAllRanges();
    expect(menu(document.querySelector("button")!)).toBe(false);
  });
});
