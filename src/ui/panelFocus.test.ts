import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cyclePanel, focusPanel, installPanelFocusMemory, panelOf } from "./panelFocus";

let remove: () => void;
beforeEach(() => {
  remove = installPanelFocusMemory();
});
afterEach(() => {
  remove();
  document.body.innerHTML = "";
});

it("a held Enter never goes on in the terminal", async () => {
  const terminal = (role: string) =>
    `<section data-terminal-role="${role}" tabindex="0"><textarea class="xterm-helper-textarea"></textarea></section>`;
  document.body.innerHTML = `<div data-project-id="p"><main class="centre">${terminal("claude")}${terminal("personal")}</main></div>
      <div class="notices"><button id="one">×</button></div>`;
  focusPanel("p", "personal");
  cyclePanel("p", -1);
  document.getElementById("one")!.focus();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  document.getElementById("one")!.remove();
  await new Promise((r) => setTimeout(r, 20));
  expect(document.activeElement).toBe(document.body);
  document.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  await vi.waitFor(() => expect(panelOf("p", document.activeElement)).toBe("claude"));
});
