// Text that an agent or a repository could write to run something, or to be read as something else, and what no part of
// the page may do with it.
import { expect, onTestFinished, vi } from "vitest";

export const HOSTILE_MARKDOWN = [
  "<script>window.pwned = 1</script>",
  '<img src="https://evil.example/x.png" onerror="window.pwned = 1">',
  '<a href="https://evil.example" onclick="window.pwned = 1">raw</a>',
  "[js](javascript:window.pwned=1)",
  "![remote](https://evil.example/tracker.png)",
  "[passwd](file:///etc/passwd)",
  "[rel](../../secret.md)",
  "[site](https://example.com/docs)",
].join("\n\n");

const RLO = "\u202E";

/** Of one line: a title, a label, a line in the log. */
export const HOSTILE_LINE = `<b onmouseover="window.pwned=1">x</b>${RLO}<img src=x onerror=1>`;

/** Also inside the shadow roots of rendered Markdown. */
export function allElements(root: ParentNode = document): Element[] {
  return [...root.querySelectorAll("*")].flatMap((el) =>
    el.shadowRoot ? [el, ...allElements(el.shadowRoot)] : [el],
  );
}

/** Call it before the text is shown, and what it gives once it is: nothing of the text runs, asks for anything or hides. */
export function watchHostileText(): () => void {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const src = vi.spyOn(HTMLImageElement.prototype, "src", "set");
  onTestFinished(() => {
    vi.unstubAllGlobals();
    src.mockRestore();
  });
  return () => {
    const elements = allElements();
    expect(elements.filter((e) => /^(SCRIPT|IMG|B|I|IFRAME)$/.test(e.tagName))).toEqual([]);
    for (const e of elements) {
      for (const name of e.getAttributeNames()) expect(name).not.toMatch(/^on/);
      expect(e.getAttribute("title") ?? "").not.toContain(RLO);
      const href = e.getAttribute("href");
      if (href !== null) expect(href).toMatch(/^(https?:|mailto:|#|\.\.\/)/);
      expect(e.shadowRoot?.textContent ?? "").not.toContain(RLO);
    }
    expect(document.body.textContent).not.toContain(RLO);
    expect(src).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(window).not.toHaveProperty("pwned");
  };
}
