import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { createCloseFlow } from "../state/closeFlow";
import { CrashHost, WindowBoundary } from "./ErrorBoundary";

let quiet: MockInstance;
beforeEach(() => {
  // React reports a caught render error on the console as well.
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => quiet.mockRestore());

function Thrower(): null {
  throw new Error("render boom");
}

describe("ErrorBoundary", () => {
  it("the window's card keeps the close questions working", () => {
    const flow = createCloseFlow({
      projects: () => [],
      documents: () => undefined,
      show: vi.fn(),
      terminals: async () => [],
      notify: vi.fn(),
    });
    render(
      <CrashHost.Provider value={{ log: vi.fn() }}>
        <WindowBoundary closeFlow={flow.store}>
          <Thrower />
        </WindowBoundary>
      </CrashHost.Provider>,
    );
    expect(screen.getByRole("group", { name: "The window stopped working" })).toHaveTextContent(
      "Reload ends the programs running in the terminals.",
    );
    const answer = vi.fn();
    act(() =>
      flow.store.setState({
        answer,
        question: {
          kind: "unsaved",
          window: true,
          items: [{ projectId: "p1", project: "alpha", id: "a.md", title: "a.md" }],
        },
      }),
    );
    const dialog = screen.getByRole("alertdialog", {
      name: "Save the changes before closing Kodare?",
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(answer).toHaveBeenCalledWith("save");
  });
});
