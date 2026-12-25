// @vitest-environment jsdom
// The keys and the menu are tested through the pane (TerminalPane.test.tsx).
import type { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { attachClipboard } from "./clipboard";
import { promptKeys } from "./keys";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup() {
  let selected = () => {};
  const t = {
    getSelection: () => "sel",
    onSelectionChange: (f: () => void) => {
      selected = f;
      return { dispose: () => (selected = () => {}) };
    },
    modes: { mouseTrackingMode: "none" },
    buffer: { active: { type: "normal" } },
    paste: vi.fn(),
  };
  const el = document.createElement("div");
  const ipc = {
    clipboardRead: vi.fn(async () => "text" as string | null),
    clipboardWrite: vi.fn(async () => undefined),
  };
  const deps = {
    ipc,
    promptKeys: vi.fn(() => promptKeys("claude", "claude")),
    send: vi.fn(),
    finding: vi.fn(() => false),
    report: vi.fn(),
    inform: vi.fn(),
  };
  const clipboard = attachClipboard(t as unknown as Terminal, el, deps);
  return { t, el, ipc, deps, clipboard, select: () => selected() };
}

const WAYS = [
  ["Ctrl+V", "contextPaste"],
  ["Paste in the menu, Ctrl+Shift+V", "paste"],
  ["a paste event of the page (Shift+Insert)", "event"],
] as const;

/** The event comes to xterm's own field, inside the terminal. */
function pasteBy(
  how: (typeof WAYS)[number][1],
  { el, clipboard }: Pick<ReturnType<typeof setup>, "el" | "clipboard">,
  text = "",
) {
  const reachedXterm = vi.fn();
  if (how === "contextPaste") clipboard.contextPaste();
  else if (how === "paste") clipboard.paste("clipboard");
  else {
    const field = el.appendChild(document.createElement("textarea"));
    field.addEventListener("paste", reachedXterm);
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(event, { clipboardData: { getData: () => text } });
    expect(field.dispatchEvent(event)).toBe(false);
  }
  expect(reachedXterm).not.toHaveBeenCalled();
  return vi.runAllTimersAsync();
}

describe("the terminal's clipboard", () => {
  it.each(WAYS)("%s pastes without control characters, past xterm", async (_, how) => {
    // The rest would run as typed if it could end the bracketed paste.
    const evil = "echo a\x1b[201~echo b\r";
    const s = setup();
    s.ipc.clipboardRead.mockResolvedValue(evil);
    await pasteBy(how, s, evil);
    expect(s.t.paste.mock.calls).toEqual([["echo a[201~echo b\r"]]);
    expect(s.deps.send).not.toHaveBeenCalled();
  });

  it("a picture's bytes offered as text are never typed", async () => {
    const { t, ipc, deps, clipboard } = setup();
    ipc.clipboardRead.mockResolvedValue("\ufffdPNG\r\n\x1a\n\0\0\0\rIHDR\ufffd\ufffd");
    clipboard.contextPaste();
    await vi.runAllTimersAsync();
    expect(t.paste).not.toHaveBeenCalled();
    expect(deps.send).toHaveBeenCalledExactlyOnceWith("\x16");
  });

  it("the middle click pastes the primary selection, unless the program tracks the mouse or nothing is selected", async () => {
    const { t, el, ipc, deps } = setup();
    ipc.clipboardRead.mockResolvedValue("sel\x1b");
    const click = async () => {
      const own = ["mousedown", "mouseup"].map((type) =>
        el.dispatchEvent(new MouseEvent(type, { button: 1, cancelable: true })),
      );
      await vi.runAllTimersAsync();
      return own;
    };
    // WebKit's own paste is prevented: it would come twice.
    expect(await click()).toEqual([false, false]);
    expect(ipc.clipboardRead).toHaveBeenCalledExactlyOnceWith("primary");
    expect(t.paste.mock.calls).toEqual([["sel"]]);
    t.modes.mouseTrackingMode = "vt200";
    expect(await click()).toEqual([true, true]);
    expect(ipc.clipboardRead).toHaveBeenCalledOnce();
    t.modes.mouseTrackingMode = "none";
    ipc.clipboardRead.mockResolvedValue(null);
    await click();
    expect(t.paste).toHaveBeenCalledOnce();
    expect(deps.send).not.toHaveBeenCalled();
    expect(deps.inform).not.toHaveBeenCalled();
  });

  it("does nothing once disposed: a paste under way, a selection, a middle click", async () => {
    const { t, el, ipc, clipboard, select } = setup();
    clipboard.paste("clipboard");
    select();
    clipboard.dispose();
    el.dispatchEvent(new MouseEvent("mouseup", { button: 1 }));
    await vi.runAllTimersAsync();
    expect(t.paste).not.toHaveBeenCalled();
    expect(ipc.clipboardWrite).not.toHaveBeenCalled();
    expect(ipc.clipboardRead).toHaveBeenCalledTimes(1);
  });
});
