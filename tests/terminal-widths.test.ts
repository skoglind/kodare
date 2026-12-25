// @vitest-environment node
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { WIDTHS_FILE, widthsSource } from "./terminal-screen/widths";

it("the screen model counts cells as the installed xterm.js (else: node tests/terminal-screen/widths.ts)", () => {
  expect(readFileSync(WIDTHS_FILE, "utf8") === widthsSource()).toBe(true);
});
