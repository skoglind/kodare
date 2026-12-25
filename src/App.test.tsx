import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { testServices } from "./test/appServices";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import { Dialog } from "./ui/Dialog";
import { createProjectStore } from "./state/projectStore";
import { FakeBackend } from "./test/fixtures";
import { setShortcutOverrides } from "./state/shortcuts";

function renderApp() {
  const services = {
    ...testServices(),
    pickDirectory: async () => "/w/a",
    newDocument: vi.fn((_projectId: string) => {}),
    quickOpen: {
      last: () => null,
      refresh: async () => ({ files: ["README.md"], limited: false }),
      recents: () => [],
      choose: () => {},
    },
  };
  const store = createProjectStore(new FakeBackend());
  render(<App store={store} services={services} />);
  return { services, store };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1400, 800),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const openFolder = () =>
  act(async () => {
    fireEvent.click(screen.getAllByRole("button", { name: "Open folder" })[0]!);
  });

const activeView = () => document.querySelector<HTMLElement>(".project:not([hidden])")!;

describe("keyboard and terminal defaults", () => {
  const keyOn = async (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };
  const ctrlN = { key: "n", code: "KeyN", ctrlKey: true };

  it("Ctrl+N in a terminal goes to the shell; elsewhere it is a new document", async () => {
    const { services } = renderApp();
    await openFolder();
    const pane = within(activeView()).getByRole("region", { name: "Personal" });
    const target = pane.querySelector<HTMLElement>(".terminal__placeholder")!;
    const seen = vi.fn();
    target.addEventListener("keydown", seen);
    const inTerminal = await keyOn(target, ctrlN);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(inTerminal.defaultPrevented).toBe(false);
    expect(services.newDocument).not.toHaveBeenCalled();
    await keyOn(target, { key: "p", code: "KeyP", ctrlKey: true });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Quick open" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Go to file" }), { key: "Escape" });

    const elsewhere = await keyOn(within(activeView()).getByRole("tab", { name: "Files" }), ctrlN);
    expect(elsewhere.defaultPrevented).toBe(true);
    expect(services.newDocument).toHaveBeenCalledTimes(1);
    try {
      setShortcutOverrides({ newDocument: "Ctrl+Alt+N" });
      await keyOn(target, { key: "n", ctrlKey: true, altKey: true });
      expect(services.newDocument).toHaveBeenCalledTimes(1);
    } finally {
      setShortcutOverrides({});
    }
  });
});

describe("shortcuts, modal dialogs and hidden panels", () => {
  const key = (init: KeyboardEventInit) =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      );
    });

  it("while a modal dialog is open the shortcuts wait: a close question's save dialog must stay", async () => {
    const { services, store } = renderApp();
    await openFolder();
    const documents = () => store.getState().projects[0]!.state.layout.documentsVisible;
    const dialog = render(
      <Dialog role="dialog" labelId="q" onEscape={() => {}}>
        <p id="q">Question</p>
      </Dialog>,
    );
    await key({ key: "p", code: "KeyP", ctrlKey: true });
    await key({ key: "n", code: "KeyN", ctrlKey: true });
    await key({ key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    expect(screen.queryByRole("dialog", { name: "Quick open" })).toBeNull();
    expect(services.newDocument).not.toHaveBeenCalled();
    expect(documents()).toBe(true);
    dialog.unmount();
    await key({ key: "n", code: "KeyN", ctrlKey: true });
    await key({ key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    expect(services.newDocument).toHaveBeenCalledTimes(1);
    expect(documents()).toBe(false);
  });
});
