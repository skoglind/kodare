import { describe, expect, it } from "vitest";
import { stripAnsi } from "./ansi";

describe("stripAnsi", () => {
  it.each([
    ["colours", "\x1b[31merror\x1b[0m done", "error done"],
    ["256 colours and bold", "\x1b[1;38;5;196mX\x1b[m", "X"],
    ["truecolour with colons", "\x1b[38:2::255:0:0mX\x1b[0m", "X"],
    ["cursor movement and erase", "a\x1b[2K\x1b[1Gb\x1b[?25l", "ab"],
    ["8-bit CSI", "\x9b31mred\x9b0m", "red"],
    ["window title (OSC, BEL)", "\x1b]0;title\x07text", "text"],
    ["hyperlink (OSC 8, ESC \\)", "\x1b]8;;https://e.com\x1b\\link\x1b]8;;\x1b\\", "link"],
    ["charset selection and keypad mode", "\x1b(Bx\x1b=y\x1b>", "xy"],
    ["DCS", "\x1bPq#0;2;0;0;0\x1b\\after", "after"],
    ["bell, backspace and a lone ESC", "a\x07b\x08c\x1b", "abc"],
    ["tabs, line breaks and CR stay", "a\tb\r\nc\rd\n", "a\tb\r\nc\rd\n"],
    ["Unicode stays", "åäö 😀 \x1b[32m✓\x1b[0m", "åäö 😀 ✓"],
    ["an unterminated OSC ends at the line", "\x1b]0;oops\nnext", "\nnext"],
  ])("%s", (_name, input, expected) => {
    expect(stripAnsi(input)).toBe(expected);
  });
});
