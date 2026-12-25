import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { createClaudeWaiting } from "../state/claudeWaiting";
import { claudeStatus } from "../test/fixtures";
import { AskingNotice } from "./AskingNotice";

beforeEach(() => void vi.spyOn(document, "hasFocus").mockReturnValue(true));

function setup() {
  const waiting = createClaudeWaiting({ isActive: () => true });
  const terminal = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Claude" });
  const onShow = vi.fn(() => terminal().focus());
  const typed = vi.fn();
  render(
    <>
      <div data-project-id="p1">
        <section data-terminal-role="claude">
          <textarea className="xterm-helper-textarea" aria-label="Claude" onKeyDown={typed} />
        </section>
      </div>
      <input aria-label="Document" />
      <AskingNotice waiting={waiting} project={{ id: "p1", name: "al\u202Epha" }} onShow={onShow} />
    </>,
  );
  const ask = (at: number, projectId = "p1") =>
    act(() =>
      waiting
        .getState()
        .report(projectId, claudeStatus({ state: "asking", event: "PermissionRequest", at })),
    );
  const goesOn = () =>
    act(() =>
      waiting.getState().report("p1", claudeStatus({ state: "busy", event: "PostToolUse" })),
    );
  const show = () => screen.queryByRole("button", { name: "Show in the terminal" });
  const field = () => screen.getByRole("textbox", { name: "Document" });
  return { ask, goesOn, show, field, terminal, onShow, typed };
}

it("a click shows the terminal; a held Enter does so on its way up, so none reaches the question", async () => {
  const { ask, show, terminal, onShow, typed } = setup();
  ask(1);
  fireEvent.click(show()!);
  expect(onShow).toHaveBeenLastCalledWith("p1");
  await waitFor(() => expect(show()).toBeNull());

  act(() => terminal().blur());
  await waitFor(() => expect(show()).toBeVisible());
  act(() => show()!.focus());
  // An Enter that began elsewhere is not one on the button.
  fireEvent.keyUp(show()!, { key: "Enter" });
  for (let i = 0; i < 3; i++) {
    // Not prevented, the browser would click.
    expect(fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: i > 0 })).toBe(false);
  }
  expect(onShow).toHaveBeenCalledTimes(1);
  fireEvent.keyUp(document.activeElement!, { key: "Enter" });
  expect(onShow).toHaveBeenCalledTimes(2);
  expect(typed).not.toHaveBeenCalled();
  expect(terminal()).toHaveFocus();
});
