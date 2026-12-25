// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { mountHtml } from "./shadowHtml";

function mount(onClick = vi.fn()) {
  const host = document.createElement("div");
  const { body, dispose } = mountHtml(host, {
    css: "",
    className: "md",
    html: '<p>text <a href="https://x.test">link</a> <img alt="i" src="data:,"></p>',
    onClick,
  });
  const fire = (el: Element, type: string) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, composed: true });
    el.dispatchEvent(e);
    return e;
  };
  return { body, dispose, fire, onClick };
}

describe("mountHtml", () => {
  it("never lets a click on a link navigate, and still reports it", () => {
    const { body, fire, onClick } = mount();
    expect(fire(body.querySelector("a")!, "click").defaultPrevented).toBe(true);
    expect(onClick).toHaveBeenCalledOnce();
  });
});
