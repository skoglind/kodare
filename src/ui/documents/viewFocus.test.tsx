import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as D from "../../state/documents";
import { fakeTasks, tasksOf, tasksSummary, tid } from "../../test/taskFixtures";
import { setup } from "./documentsPanel.testkit";

/** Every key it gets goes to the program in it. */
function terminal() {
  const pane = document.createElement("section");
  pane.dataset.terminalRole = "claude";
  pane.innerHTML = '<div class="xterm"><textarea class="xterm-helper-textarea"></textarea></div>';
  document.body.append(pane);
  const input = pane.querySelector("textarea")!;
  const keys = vi.fn();
  input.addEventListener("keydown", (e) => keys(e.key));
  act(() => input.focus());
  return { input, keys };
}
afterEach(() => document.querySelectorAll("[data-terminal-role]").forEach((e) => e.remove()));
type Store = ReturnType<typeof setup>["store"];
const openView = (store: Store, view: D.ViewId, asked = true) =>
  act(async () => {
    store.getState().openView(view);
    if (asked) store.getState().requestFocus(D.viewTabId(view));
  });

describe("a view the user opens", () => {
  it("while it is read the terminal already gets no keys", async () => {
    let answer!: () => void;
    const f = fakeTasks(tasksSummary(tasksOf("todo")));
    const real = f.services.show.getMockImplementation()!;
    f.services.show.mockImplementation(async (p, id) => {
      await new Promise<void>((r) => (answer = r));
      return real(p, id);
    });
    await act(async () => f.tasks.getState().start());
    const { store } = setup({}, "", { tasks: f.tasks });
    const { input } = terminal();
    await openView(store, `task:${tid(1)}`);
    expect(input).not.toHaveFocus();
    const frame = document.activeElement!;
    expect(screen.getByRole("tabpanel")).toContainElement(frame as HTMLElement);
    // The window loses the focus: it is still here when it comes back.
    fireEvent.blur(frame);
    expect(frame).toHaveAttribute("tabindex");
    await act(async () => answer());
    expect(screen.getByRole("region", { name: /TASK-000001/ })).toHaveFocus();
    // Focusable it would be one long text to WebKitGTK, whose end ends the web process.
    expect(frame).not.toHaveAttribute("tabindex");
  });
});
