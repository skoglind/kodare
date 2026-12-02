// T-INV-08, STAB-01 — a render exception shows an error card in the area that threw (Reload, Copy diagnostics)
// instead of blanking the window; the rest of the window, and the close questions, keep working.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { App, type AppServices } from "../App";
import { createCloseFlow } from "../state/closeFlow";
import { createProjectStore } from "../state/projectStore";
import type { Source } from "../state/sources";
import { FakeBackend } from "../test/fixtures";
import type { UsageSnapshot } from "../ipc/types";
import { useEffect } from "react";
import { TerminalHost } from "../terminal/TerminalHost";
import { ExplorerHost, type ExplorerServices } from "./explorer/ExplorerHost";
import { CrashHost, ErrorBoundary, WindowBoundary, type CrashServices } from "./ErrorBoundary";

const REPORT = "Kodare diagnostics\n\nVersion: 0.1.0";

let quiet: MockInstance;
beforeEach(() => {
  // React reports a caught render error on the console as well.
  quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => quiet.mockRestore());

function crashServices() {
  const log = vi.fn((_message: string) => undefined);
  const copy = vi.fn(async (_text: string) => undefined);
  const crash: CrashServices = { log, diagnostics: { report: async () => REPORT, copy } };
  return { ...crash, log, copy };
}

/** Throws while `broken.now` is true. */
function Thrower({ broken }: { broken: { now: boolean } }) {
  if (broken.now) throw new Error("render boom");
  return <p>child fine</p>;
}

describe("ErrorBoundary", () => {
  it("a child that throws shows the card with Reload and Copy diagnostics, and the error goes to the log", async () => {
    const crash = crashServices();
    const broken = { now: true };
    render(
      <CrashHost.Provider value={crash}>
        <ErrorBoundary area="The Explorer">
          <Thrower broken={broken} />
        </ErrorBoundary>
        <p>beside it</p>
      </CrashHost.Provider>,
    );
    const card = screen.getByRole("group", { name: "The Explorer stopped working" });
    expect(card).toHaveTextContent("render boom");
    expect(screen.getByRole("alert")).toContainElement(card);
    // What is beside the boundary stays.
    expect(screen.getByText("beside it")).toBeInTheDocument();
    // The log has the whole error and where in the tree it happened.
    expect(crash.log).toHaveBeenCalledTimes(1);
    expect(crash.log.mock.calls[0]![0]).toMatch(
      /^Render error in The Explorer: Error: render boom/,
    );
    expect(crash.log.mock.calls[0]![0]).toContain("Thrower");

    // Copy diagnostics shows the report first, then copies exactly it.
    fireEvent.click(within(card).getByRole("button", { name: "Copy diagnostics" }));
    const dialog = screen.getByRole("dialog", { name: "Copy diagnostics" });
    expect(await within(dialog).findByLabelText("Diagnostics text")).toHaveTextContent(
      "Version: 0.1.0",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Copy" }));
    expect(crash.copy).toHaveBeenCalledWith(REPORT);
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    // Reload mounts the area anew.
    broken.now = false;
    fireEvent.click(within(card).getByRole("button", { name: "Reload" }));
    expect(screen.getByText("child fine")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("without the diagnostics report (the Inbox window, tests) there is Reload only", () => {
    render(
      <ErrorBoundary area="Documents">
        <Thrower broken={{ now: true }} />
      </ErrorBoundary>,
    );
    const card = screen.getByRole("group", { name: "Documents stopped working" });
    expect(within(card).getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Copy diagnostics" })).toBeNull();
  });

  it("the line look says the same in one line (the statusbar, a widget)", () => {
    render(
      <CrashHost.Provider value={crashServices()}>
        <ErrorBoundary area="The statusbar" look="line" className="statusbar">
          <Thrower broken={{ now: true }} />
        </ErrorBoundary>
      </CrashHost.Provider>,
    );
    const line = screen.getByRole("alert");
    expect(line).toHaveClass("statusbar", "crash-line");
    expect(line).toHaveTextContent("The statusbar stopped working: render boom");
    expect(within(line).getByRole("button", { name: "Reload" })).toBeInTheDocument();
    expect(within(line).getByRole("button", { name: "Copy diagnostics" })).toBeInTheDocument();
  });

  it("the window's card keeps the close questions working (STAB-01)", () => {
    const flow = createCloseFlow({
      projects: () => [],
      documents: () => undefined,
      show: vi.fn(),
      terminals: async () => [],
      notify: vi.fn(),
    });
    render(
      <CrashHost.Provider value={crashServices()}>
        <WindowBoundary closeFlow={flow.store}>
          <Thrower broken={{ now: true }} />
        </WindowBoundary>
      </CrashHost.Provider>,
    );
    expect(screen.getByRole("group", { name: "The window stopped working" })).toHaveTextContent(
      "Closing the window still asks about unsaved documents first.",
    );
    // A close of the window asks its question beside the card, and the answer reaches the flow.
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
    const dialog = screen.getByRole("alertdialog", { name: "Save changes before closing?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save all" }));
    expect(answer).toHaveBeenCalledWith("save");
  });
});

describe("boundaries in the window (T-INV-08)", () => {
  it("a statusbar field that throws leaves the rest of the window working", async () => {
    const usage = {
      store: {
        subscribe: () => () => undefined,
        getState: () => {
          throw new Error("usage boom");
        },
      },
      show: () => () => undefined,
      trigger: () => undefined,
      setFocused: () => undefined,
      dispose: () => undefined,
    } as unknown as Source<UsageSnapshot | null>;
    const services: AppServices = {
      pickDirectory: vi.fn(async () => null),
      toggleFullscreen: vi.fn(async () => undefined),
      adjustFontSize: vi.fn(),
      usageSource: usage,
    };
    render(
      <CrashHost.Provider value={crashServices()}>
        <App store={createProjectStore(new FakeBackend())} services={services} />
      </CrashHost.Provider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "The statusbar stopped working: usage boom",
    );
    expect(screen.queryByRole("contentinfo", { name: "Status bar" })).toBeNull();
    // The shell is still there.
    expect(screen.getByText("No folder is open.")).toBeInTheDocument();
  });

  it("an Explorer that throws shows its card in the panel; the terminals stay mounted", async () => {
    const terminal = vi.fn(({ role }: { role: string }) => <div data-testid={`term-${role}`} />);
    const unmounted = vi.fn();
    function Term({ role }: { role: string }) {
      useEffect(() => unmounted, []);
      return terminal({ role });
    }
    const explorer = {
      get aiws(): never {
        throw new Error("explorer boom");
      },
    } as unknown as ExplorerServices;
    const services: AppServices = {
      pickDirectory: vi.fn(async () => "/w/a"),
      toggleFullscreen: vi.fn(async () => undefined),
      adjustFontSize: vi.fn(),
    };
    render(
      <CrashHost.Provider value={crashServices()}>
        <TerminalHost.Provider value={(slot) => <Term role={slot.role} />}>
          <ExplorerHost.Provider value={explorer}>
            <App store={createProjectStore(new FakeBackend())} services={services} />
          </ExplorerHost.Provider>
        </TerminalHost.Provider>
      </CrashHost.Provider>,
    );
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Open folder" })[0]!);
    });
    const card = screen.getByRole("group", { name: "The Explorer stopped working" });
    expect(card).toHaveTextContent("explorer boom");
    expect(card.closest(".panel--explorer")).not.toBeNull();
    expect(screen.getByTestId("term-claude")).toBeInTheDocument();
    expect(screen.getByTestId("term-personal")).toBeInTheDocument();
    expect(unmounted).not.toHaveBeenCalled();
  });
});
