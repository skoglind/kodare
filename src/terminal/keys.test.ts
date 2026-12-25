import { describe, expect, it } from "vitest";
import { matchShortcut } from "../state/shortcuts";
import { isPictureData, sanitizePaste, terminalKeyAction } from "./keys";

/** "Ctrl+Shift+C" as the event of the page; `code`: the physical key. */
function press(keys: string, code?: string) {
  const parts = keys.split("+");
  return {
    key: parts.at(-1)!,
    code,
    ctrlKey: parts.includes("Ctrl"),
    shiftKey: parts.includes("Shift"),
    altKey: parts.includes("Alt"),
    metaKey: parts.includes("Cmd"),
  };
}

describe("terminalKeyAction", () => {
  const [LINUX, MAC] = [false, true];
  it.each<[mac: boolean, keys: string, selected: boolean, action: string | null, code?: string]>([
    [LINUX, "Ctrl+Shift+C", false, "copy"],
    [LINUX, "Ctrl+Shift+v", false, "paste"],
    [LINUX, "Ctrl+v", false, "contextPaste"],
    [LINUX, "Ctrl+c", true, "copy"],
    [LINUX, "Ctrl+c", false, null],
    [LINUX, "Ctrl+z", true, null],
    [LINUX, "Ctrl+Shift+F", false, "find"],
    // A key that is not Latin counts by its place; a Latin one by its character (Dvorak).
    [LINUX, "Ctrl+Shift+С", false, "copy", "KeyC"],
    [LINUX, "Ctrl+Shift+М", false, "paste", "KeyV"],
    [LINUX, "Ctrl+Shift+А", false, "find", "KeyF"],
    [LINUX, "Ctrl+Shift+x", false, null, "KeyC"],
    // Ctrl is the program's there, and Cmd+C and Cmd+V are the Edit menu's.
    [MAC, "Ctrl+c", true, null],
    [MAC, "Ctrl+v", false, null],
    [MAC, "Ctrl+Shift+c", true, null],
    [MAC, "Ctrl+Shift+f", false, null],
    [MAC, "Cmd+c", true, null],
    [MAC, "Cmd+v", false, null],
    [MAC, "Cmd+f", false, "find"],
    [MAC, "Cmd+а", false, "find", "KeyF"],
  ])("macOS %s: %s, with a selection %s, is %s", (mac, keys, selected, action, code) =>
    expect(terminalKeyAction(press(keys, code), selected, mac)).toBe(action),
  );

  it("leaves every key the shell needs to the shell and is not taken by the app either", () => {
    const shellKeys = [
      ...["f", "c", "z", "d", "r", "l"].map((k) => `Ctrl+${k}`),
      ...["Alt+b", "Alt+f", "ArrowUp", "Home", "End", "PageUp", "PageDown"],
      ...["F1", "F2", "F3", "F4", "F5", "F7", "F8", "F9", "F10", "F12"],
      "Ctrl+Alt+Shift+c",
    ];
    for (const k of shellKeys) {
      expect(terminalKeyAction(press(k)), k).toBeNull();
      expect(matchShortcut(press(k)), k).toBeNull();
    }
    // The terminal's own: the app must leave it to the terminal.
    expect(matchShortcut(press("Ctrl+Shift+F"))).toBeNull();
  });
});

describe("sanitizePaste", () => {
  it("removes control characters that could end bracketed paste or inject sequences", () => {
    const evil = "echo a\x1b[201~echo b\r";
    expect(sanitizePaste(evil)).toBe("echo a[201~echo b\r");
    expect(sanitizePaste("x\x9b201~y")).toBe("x201~y"); // C1 CSI
    expect(sanitizePaste("a\x00b\x07c\x7fd\x08e")).toBe("abcde");
  });
});

describe("isPictureData", () => {
  it.each([
    ["PNG as Latin-1", "\x89PNG\r\n\x1a\n\0\0\0\rIHDR"],
    ["PNG with replaced bytes", "\ufffdPNG\r\n\x1a\n"],
    ["PNG with other line ends", "\ufffdPNG\n\x1a\n"],
    ["JPEG", "\xff\xd8\xff\xe0\0\x10JFIF\0"],
    ["JPEG with replaced bytes", "\ufffd\ufffd\ufffd\ufffd\0\x10Exif\0"],
    ["GIF", "GIF89a\x01\0\x01\0"],
    ["WebP", "RIFF\x1a\0\0\0WEBPVP8 "],
  ])("knows %s", (_, text) => expect(isPictureData(text)).toBe(true));

  it.each(["PNG\nand JPEG", "GIF89a is a format", "RIFF and WEBP", "\ufffd", "JFIF", "", "åPNG"])(
    "leaves %j as text",
    (text) => expect(isPictureData(text)).toBe(false),
  );
});
