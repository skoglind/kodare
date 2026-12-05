// AC-M0-03 (root element) and T-M1-06 — application shell against a fake backend.
// AC-M1-01/-27 (drag, U part), -02, -05, -06, -07, -08 (picker stubbed), -10, -11, -12.
// Element sizes are stubbed to a 1400×800 window (0×0 inside hidden projects, like display:none) so widths can be
// computed by hand (see src/state/layout.test.ts). Drags send several pointer moves to `window`, as a browser does
// while the button is held, so re-renders during a gesture are exercised.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi, type Mock } from "vitest";
import type { FileList, GitStatus } from "./ipc/types";
import { App, type AppServices } from "./App";
import { Dialog } from "./ui/Dialog";
import { createActivityStore, linkActivity } from "./state/activity";
import { createClaudeWaiting, linkClaudeWaiting } from "./state/claudeWaiting";
import { createProjectStore } from "./state/projectStore";
import { FakeBackend } from "./test/fixtures";
import {
  matchShortcut,
  setShortcutOverrides,
  SUGGESTED_SHORTCUTS,
  type DocumentAction,
  type ShortcutAction,
} from "./ui/shortcuts";
import { panelOf } from "./ui/panelFocus";
import { WorkspaceHost, type WorkspaceServices } from "./widgets/WorkspaceHost";
import { createGlobalSettingsStore } from "./state/settingsStore";
import { guideRequest, requestGuide } from "./ui/guide/guideRequest";
import { createSource } from "./state/sources";
import { defineWidget } from "./widgets/registry";
import { fakeTasks, tasksOf, tasksSummary } from "./test/taskFixtures";
import { tasksWidget } from "./widgets/tasks/TasksWidget";
import { tasksTab } from "./widgets/tasks/TasksTab";
import { decisionsTab, decisionsWidget } from "./widgets/decisions/DecisionsWidget";
import { createDecisionsStore } from "./state/decisions";
import type { DecisionsSummary, DecisionsUpdate } from "./ipc/types";
import type { EffectiveSettings } from "./ipc/types";

type TestServices = AppServices & {
  pickDirectory: ReturnType<typeof vi.fn>;
  toggleFullscreen: ReturnType<typeof vi.fn>;
  adjustFontSize: ReturnType<typeof vi.fn>;
  adjustZoom: ReturnType<typeof vi.fn>;
  newDocument: ReturnType<typeof vi.fn>;
  openSettings: ReturnType<typeof vi.fn>;
  openNextDecision: ReturnType<typeof vi.fn>;
  openDecisionInbox: ReturnType<typeof vi.fn>;
  openDocumentsWindow: ReturnType<typeof vi.fn>;
  quickOpen: NonNullable<AppServices["quickOpen"]> & {
    refresh: Mock<(projectId: string) => Promise<FileList>>;
    choose: Mock<(projectId: string, path: string, line: number | null) => void>;
  };
};

const FILES = {
  files: ["README.md", "src/main.rs", "src/lib/util.rs", "docs/guide.md"],
  limited: false,
};

function renderApp(
  picks: (string | null)[] = [],
  workspace?: WorkspaceServices,
  extra: Partial<AppServices> = {},
) {
  const services: TestServices = {
    ...extra,
    pickDirectory: vi.fn(async () => picks.shift() ?? null),
    toggleFullscreen: vi.fn(async () => {}),
    adjustFontSize: vi.fn((_step: 1 | -1 | 0) => {}),
    adjustZoom: vi.fn((_step: 1 | -1 | 0) => {}),
    newDocument: vi.fn((_projectId: string) => {}),
    openSettings: vi.fn((_projectId: string) => {}),
    openNextDecision: vi.fn((_projectId: string) => {}),
    openDecisionInbox: vi.fn((_projectId: string) => {}),
    openDocumentsWindow: vi.fn(() => {}),
    quickOpen: {
      last: () => null,
      refresh: vi.fn(async (_projectId: string) => FILES),
      recents: () => ["docs/guide.md"],
      choose: vi.fn((_projectId: string, _path: string, _line: number | null) => {}),
    },
  };
  const store = createProjectStore(new FakeBackend());
  const app = <App store={store} services={services} />;
  render(
    workspace ? <WorkspaceHost.Provider value={workspace}>{app}</WorkspaceHost.Provider> : app,
  );
  return { services, store };
}

const rect = (w: number, h: number) => ({
  x: 0,
  y: 0,
  top: 0,
  left: 0,
  right: w,
  bottom: h,
  width: w,
  height: h,
  toJSON: () => ({}),
});

/** Minimal ResizeObserver: `fire()` re-measures every observed element, like a layout pass. */
class FakeResizeObserver {
  static all = new Set<FakeResizeObserver>();
  constructor(private cb: () => void) {}
  observe() {
    FakeResizeObserver.all.add(this);
  }
  disconnect() {
    FakeResizeObserver.all.delete(this);
  }
  static fire() {
    act(() => FakeResizeObserver.all.forEach((o) => o.cb()));
  }
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.closest("[hidden]") ? rect(0, 0) : rect(1400, 800);
  });
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  FakeResizeObserver.all.clear();
});

const press = (key: string, init: KeyboardEventInit = { ctrlKey: true, shiftKey: true }) =>
  act(async () => {
    fireEvent.keyDown(window, { key, ...init });
  });

/** Clicks `+` (or the empty-state action) `n` times; the stubbed picker returns the next queued path. */
async function openFolders(n: number) {
  for (let i = 0; i < n; i++) {
    await act(async () => {
      fireEvent.click(screen.getAllByRole("button", { name: "Open folder" })[0]!);
    });
  }
}

const tabButtons = () => [...document.querySelectorAll<HTMLElement>("[data-project-tab]")];
const tabs = () => tabButtons().map((t) => t.textContent);
const selected = () =>
  document.querySelector('[data-project-tab][aria-current="true"]')?.textContent;
const activeView = () => document.querySelector<HTMLElement>(".project:not([hidden])")!;
const width = (panel: string) =>
  activeView().querySelector<HTMLElement>(`.panel--${panel}`)?.style.width ?? "collapsed";

/** A drag gesture: press on the handle, move through `steps` (cumulative offsets) on window, release. */
async function drag(name: string, steps: [number, number][], release = true) {
  const handle = within(activeView()).getByRole("separator", { name });
  await act(async () => {
    fireEvent.pointerDown(handle, { button: 0, buttons: 1, clientX: 500, clientY: 400 });
  });
  for (const [dx, dy] of steps) {
    await act(async () => {
      fireEvent.pointerMove(window, { buttons: 1, clientX: 500 + dx, clientY: 400 + dy });
    });
  }
  if (release) {
    await act(async () => {
      fireEvent.pointerUp(window, { buttons: 0 });
    });
  }
  return handle;
}
/** Offsets from 0 to `to` in steps of `step` px (sign taken from `to`). */
const ramp = (to: number, step = 10): [number, number][] => {
  const out: [number, number][] = [];
  for (let d = step; d < Math.abs(to); d += step) out.push([Math.sign(to) * d, 0]);
  out.push([to, 0]);
  return out;
};

describe("App shell", () => {
  it("renders the #app-root element", () => {
    renderApp();
    expect(document.querySelector("#app-root")).toBeInTheDocument();
  });

  it("shows an empty state with the logo and an Open folder action", () => {
    renderApp();
    expect(screen.getByText("No folder is open.")).toBeInTheDocument();
    expect(document.querySelector(".empty__logo")).toBeInTheDocument();
    expect(tabs()).toEqual([]);
  });

  it("with no folder open, Ctrl+, and the start screen's Settings show the global settings (T-INV-76, SET-06)", async () => {
    const globalSettings = { store: createGlobalSettingsStore(), write: vi.fn(async () => {}) };
    const { services } = renderApp(["/w/a"], undefined, { globalSettings });
    await press(",", { ctrlKey: true });
    expect(services.openSettings).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    expect(screen.getByText(/No folder is open: these are the global settings/)).toBeVisible();
    // Global only: no Project tab.
    expect(screen.queryByRole("tab")).toBeNull();
    expect(document.querySelector('[data-settings-tab="global"]')).not.toBeNull();
    const back = screen.getByRole("button", { name: "← Start screen" });
    expect(document.activeElement).toBe(back);
    expect(screen.queryByText("No folder is open.")).toBeNull();
    // Back: the start screen, the focus on its Settings button.
    await act(async () => {
      fireEvent.click(back);
      await new Promise((r) => setTimeout(r, 0));
    });
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(screen.getByText("No folder is open.")).toBeInTheDocument();
    expect(document.activeElement).toBe(settings);
    await act(async () => {
      fireEvent.click(settings);
    });
    expect(screen.getByRole("heading", { name: "Settings" })).toBeInTheDocument();
    // A folder opened meanwhile (the tab bar's +) replaces them; closing it shows the start screen again.
    await openFolders(1);
    expect(tabs()).toEqual(["a"]);
    expect(screen.queryByRole("button", { name: "← Start screen" })).toBeNull();
    // With a project, Ctrl+, opens its Settings tab as before.
    await press(",", { ctrlKey: true });
    expect(services.openSettings).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close a" }));
    });
    expect(screen.getByText("No folder is open.")).toBeInTheDocument();
  });

  it("without the global settings services the start screen offers no Settings", () => {
    renderApp();
    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
  });

  it("lists the recent folders on the start screen and in the + menu, the missing one marked (T-INV-57)", async () => {
    const recentProjects = vi.fn(async () => [
      { root: "/srv/old", exists: true },
      { root: "/srv/gone", exists: false },
    ]);
    const { store } = renderApp([], undefined, { recentProjects });
    await act(async () => store.getState().setRecent(["/srv/old", "/srv/gone"]));
    expect(recentProjects).toHaveBeenCalled();
    expect(await screen.findByText("Not found")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^old/ }));
    });
    expect(tabs()).toEqual(["old"]);
    // Open now, so no longer offered; + lists the rest under "Open folder…".
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
    });
    expect(screen.getByRole("menuitem", { name: /^Open folder…/ })).toBeEnabled();
    expect(screen.getByRole("menuitem", { name: "gone — /srv (not found)" })).toBeDisabled();
    expect(screen.queryByRole("menuitem", { name: /^old/ })).toBeNull();
  });

  it("+ opens the picker; the chosen folder becomes an active tab with the full path as tooltip", async () => {
    // AC-M1-07, AC-M1-08
    const { services } = renderApp(["/home/u/alpha"]);
    await openFolders(1);
    expect(services.pickDirectory).toHaveBeenCalledTimes(1);
    expect(tabs()).toEqual(["alpha"]);
    expect(screen.getByRole("button", { name: "alpha" })).toHaveAttribute("title", "/home/u/alpha");
    expect(selected()).toBe("alpha");
    expect(screen.queryByText("No folder is open.")).not.toBeInTheDocument();
  });

  it("the setup guide opens by itself at a first start, and from the start screen (TASK-000087)", async () => {
    const guide = (offered: boolean) => ({
      settings: { store: createGlobalSettingsStore(), write: vi.fn(async () => undefined) },
      done: vi.fn(async () => undefined),
      offered: vi.fn(async () => offered),
    });
    const first = guide(true);
    renderApp([], undefined, { guide: first });
    expect(await screen.findByRole("dialog", { name: "Welcome to Kodare" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip the guide" }));
    expect(first.done).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    cleanup();
    const later = guide(false);
    renderApp([], undefined, { guide: later });
    await act(async () => undefined);
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Set up Kodare" }));
    expect(screen.getByRole("dialog", { name: "Welcome to Kodare" })).toBeInTheDocument();
  });

  it("Settings' Setup guide… opens the guide; closing it clears the request (TASK-000087)", async () => {
    renderApp([], undefined, {
      guide: {
        settings: { store: createGlobalSettingsStore(), write: vi.fn(async () => undefined) },
        done: vi.fn(async () => undefined),
        offered: vi.fn(async () => false),
      },
    });
    await act(async () => undefined);
    act(() => requestGuide());
    expect(screen.getByRole("dialog", { name: "Welcome to Kodare" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Skip the guide" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(guideRequest.getState().open).toBe(false);
  });

  it("warnings and errors are in the strip at the top, info and success the toast (TASK-000085)", () => {
    const { store } = renderApp();
    act(() => {
      store.getState().notify("Could not copy", "warning");
      store.getState().notify("Save failed", "error");
      store.getState().notify("Copied a.txt", "info");
      store.getState().notify("Saved.", "success");
    });
    const strip = screen.getByRole("region", { name: "Notices" });
    expect(strip).toHaveTextContent("Could not copy");
    expect(strip).toHaveTextContent("Save failed");
    expect(strip).not.toHaveTextContent("Copied a.txt");
    const toast = document.querySelector(".notices")!;
    expect(toast).toHaveTextContent("Copied a.txt");
    expect(toast).toHaveTextContent("Saved.");
    expect(toast).not.toHaveTextContent("Could not copy");
    // The strip comes before the panels: it pushes them down.
    expect(strip.nextElementSibling).toHaveClass("workspace");
  });

  it("cancelling the picker changes nothing; Ctrl+Shift+N opens it too", async () => {
    const { services } = renderApp([null]);
    await press("N");
    expect(services.pickDirectory).toHaveBeenCalledTimes(1);
    expect(tabs()).toEqual([]);
    // Neither the strip (warnings) nor the toast (info) holds a notice.
    for (const s of screen.getAllByRole("status")) expect(s).toBeEmptyDOMElement();
  });

  it("the picker is never shown twice at once, and held keys do not repeat it", async () => {
    // Review F-T-M1-06-04
    const { services } = renderApp();
    let close = (_: string | null) => {};
    services.pickDirectory.mockImplementation(() => new Promise((r) => (close = r)));
    const [emptyStateOpen, plus] = screen.getAllByRole("button", { name: "Open folder" });
    await act(async () => {
      fireEvent.click(emptyStateOpen!);
      fireEvent.click(plus!);
    });
    await press("N");
    expect(services.pickDirectory).toHaveBeenCalledTimes(1);
    await act(async () => close(null));
    await press("N", { ctrlKey: true, shiftKey: true, repeat: true });
    expect(services.pickDirectory).toHaveBeenCalledTimes(1);
  });

  it("keeps every project mounted and shows only the active one", async () => {
    renderApp(["/w/a", "/w/b"]);
    await openFolders(2);
    const views = document.querySelectorAll<HTMLElement>(".project");
    expect([...views].map((v) => v.hidden)).toEqual([true, false]);
    fireEvent.click(screen.getByRole("button", { name: "a" }));
    expect([...views].map((v) => v.hidden)).toEqual([false, true]);
  });

  it("a project shown again has its real widths immediately (hidden projects measure 0×0)", async () => {
    // Review F-T-M1-06-03
    renderApp(["/w/a", "/w/b"]);
    await openFolders(2); // a is now hidden
    FakeResizeObserver.fire(); // layout pass while a is hidden: a measures 0×0
    fireEvent.click(screen.getByRole("button", { name: "a" }));
    expect(width("explorer")).toBe("260px");
    expect(width("documents")).toBe("520px");
  });

  it("a hidden project keeps its last real size (terminals must never be sized to 0 while hidden)", async () => {
    renderApp(["/w/a", "/w/b"]);
    await openFolders(2);
    FakeResizeObserver.fire(); // a is hidden and measures 0×0
    const hidden = document.querySelector<HTMLElement>('.project[data-project-id="p1"]')!;
    expect(hidden.querySelector<HTMLElement>(".panel--explorer")!.style.width).toBe("260px");
    expect(
      within(hidden).getByRole("region", { name: "Claude Code", hidden: true }).style.height,
    ).toBe("478px");
  });

  it("Ctrl+Shift+PageUp/PageDown switch projects with wrapping; switching may repeat", async () => {
    // AC-M1-11
    renderApp(["/w/a", "/w/b", "/w/c"]);
    await openFolders(3);
    expect(selected()).toBe("c");
    await press("PageDown");
    expect(selected()).toBe("a");
    await press("PageUp");
    expect(selected()).toBe("c");
    await press("PageUp", { ctrlKey: true, shiftKey: true, repeat: true });
    expect(selected()).toBe("b");
  });

  it("Alt+1 … Alt+9 select the project tab with that number; a missing one does nothing (D-104)", async () => {
    renderApp(["/w/a", "/w/b", "/w/c"]);
    await openFolders(3);
    expect(selected()).toBe("c");
    await press("1", { altKey: true });
    expect(selected()).toBe("a");
    await press("2", { altKey: true });
    expect(selected()).toBe("b");
    await press("9", { altKey: true });
    expect(selected()).toBe("b");
    // AltGr+2 types "@" on Nordic layouts: not taken.
    await press("@", { altKey: true });
    expect(selected()).toBe("b");
    expect(screen.getByRole("button", { name: "c" })).toHaveAttribute("data-slot", "3");
    expect(screen.getByRole("button", { name: "c" })).toHaveAttribute("aria-keyshortcuts", "Alt+3");
  });

  it("changed keys apply at once; a field recording a shortcut gets the keys itself (D-108)", async () => {
    renderApp(["/w/a", "/w/b"]);
    await openFolders(2);
    act(() => setShortcutOverrides({ selectProject: "Ctrl+Alt" }));
    await press("1", { altKey: true });
    expect(selected()).toBe("b");
    await press("1", { ctrlKey: true, altKey: true });
    expect(selected()).toBe("a");
    expect(screen.getByRole("button", { name: "b" })).toHaveAttribute(
      "aria-keyshortcuts",
      "Ctrl+Alt+2",
    );
    const field = document.createElement("input");
    field.setAttribute("data-shortcut-capture", "");
    document.body.append(field);
    await act(async () => {
      fireEvent.keyDown(field, { key: "PageDown", ctrlKey: true, shiftKey: true });
    });
    expect(selected()).toBe("a");
    field.remove();
    act(() => setShortcutOverrides({}));
  });

  it("a project with unsaved documents stays open when the question is cancelled (F-T-M3-07-01)", async () => {
    const { services } = renderApp(["/w/a"]);
    await openFolders(1);
    services.confirmCloseProject = vi.fn(async () => false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close a" }));
    });
    expect(services.confirmCloseProject).toHaveBeenCalled();
    expect(tabs()).toEqual(["a"]);
    services.confirmCloseProject = vi.fn(async () => true);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close a" }));
    });
    expect(tabs()).toEqual([]);
  });

  it("closing a tab activates a neighbour and keeps focus in the bar; the last close shows the empty state", async () => {
    // AC-M1-12
    renderApp(["/w/a", "/w/b"]);
    await openFolders(2);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close b" }));
    });
    expect(tabs()).toEqual(["a"]);
    expect(selected()).toBe("a");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "a" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Close a" }));
    });
    expect(tabs()).toEqual([]);
    expect(screen.getByText("No folder is open.")).toBeInTheDocument();
  });

  it("panels toggle independently by shortcut and by the bottom-bar controls", async () => {
    // AC-M1-02
    renderApp(["/w/a"]);
    await openFolders(1);
    const explorerToggle = screen.getByRole("button", { name: "Explorer" });
    const documentsToggle = screen.getByRole("button", { name: "Documents" });
    expect(explorerToggle).toHaveAttribute("aria-pressed", "true");

    await press("B");
    expect(width("explorer")).toBe("collapsed");
    expect(explorerToggle).toHaveAttribute("aria-pressed", "false");
    expect(width("documents")).toBe("520px");

    fireEvent.click(documentsToggle);
    expect(width("documents")).toBe("collapsed");
    fireEvent.click(explorerToggle);
    await press("D");
    expect(width("explorer")).toBe("260px");
    expect(width("documents")).toBe("520px");
  });

  it("Ctrl+Shift+H shows the Explorer's Files tab and focuses Search in files (UX-14)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      const { store } = renderApp(["/w/a"]);
      await openFolders(1);
      const id = store.getState().activeId!;
      act(() => store.getState().setLeftTab(id, "workspace"));
      await press("B");
      expect(width("explorer")).toBe("collapsed");

      await press("H");
      expect(width("explorer")).toBe("260px");
      const files = within(activeView()).getByRole("tab", { name: "Files" });
      expect(files).toHaveAttribute("aria-selected", "true");
      // No Explorer services in this test: a stand-in field where the panel puts its own.
      const field = document.createElement("input");
      field.dataset.searchInFiles = id;
      document.getElementById(`left-panel-${id}-files`)!.appendChild(field);
      await press("H");
      act(() => vi.runOnlyPendingTimers());
      expect(document.activeElement).toBe(field);
    } finally {
      vi.useRealTimers();
    }
  });

  it("panel toggles are disabled without a project", () => {
    renderApp();
    expect(screen.getByRole("button", { name: "Explorer" })).toBeDisabled();
  });

  it("each project keeps its own layout across tab switches", async () => {
    // AC-M1-10
    renderApp(["/w/a", "/w/b"]);
    await openFolders(2);
    await press("B"); // hide Explorer in b
    fireEvent.click(screen.getByRole("button", { name: "a" }));
    expect(width("explorer")).toBe("260px");
    fireEvent.click(screen.getByRole("button", { name: "b" }));
    expect(width("explorer")).toBe("collapsed");
  });

  it("Ctrl+Shift+Enter zooms the focused terminal to fill the area; repeating restores the split", async () => {
    // AC-M1-06; review F-T-M1-06-02: the zoomed pane must carry no fixed size.
    renderApp(["/w/a"]);
    await openFolders(1);
    const view = within(activeView());
    const personal = view.getByRole("region", { name: "Personal" });
    const claude = view.getByRole("region", { name: "Claude Code" });
    expect(personal.style.flexGrow).toBe("0");
    personal.focus();
    await press("Enter");
    expect(claude).not.toBeVisible();
    expect(personal).toHaveClass("terminal--zoomed");
    expect([personal.style.height, personal.style.flexGrow]).toEqual(["", ""]);
    expect(view.queryByRole("separator", { name: "Resize terminals" })).toBeNull();
    await press("Enter");
    expect(claude).toBeVisible();
    expect(personal.style.flexGrow).toBe("0");
    expect(view.getByRole("separator", { name: "Resize terminals" })).toBeInTheDocument();
  });

  it("Ctrl+= / Ctrl+- / Ctrl+0 change the terminal font size (AC-M2-21)", async () => {
    const { services } = renderApp();
    await press("=", { ctrlKey: true });
    await press("-", { ctrlKey: true });
    await press("0", { ctrlKey: true });
    expect(services.adjustFontSize.mock.calls).toEqual([[1], [-1], [0]]);
  });

  it("Ctrl+Alt+= (or +) / Ctrl+Alt+- / Ctrl+Alt+0 zoom every window; the terminal font keys stay (T-INV-73)", async () => {
    const { services } = renderApp();
    await press("=", { ctrlKey: true, altKey: true });
    await press("+", { ctrlKey: true, altKey: true, shiftKey: true });
    await press("-", { ctrlKey: true, altKey: true });
    await press("0", { ctrlKey: true, altKey: true });
    expect(services.adjustZoom.mock.calls).toEqual([[1], [1], [-1], [0]]);
    expect(services.adjustFontSize).not.toHaveBeenCalled();
  });

  it("F11 toggles fullscreen one call at a time; a failure becomes a notice", async () => {
    // AC-M1-05; review F-T-M1-06-04
    const { services } = renderApp();
    let finish = () => {};
    services.toggleFullscreen.mockImplementationOnce(() => new Promise<void>((r) => (finish = r)));
    await press("F11", {});
    await press("F11", {});
    expect(services.toggleFullscreen).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(services.toggleFullscreen).toHaveBeenCalledTimes(2);
    await press("F11", { repeat: true });
    expect(services.toggleFullscreen).toHaveBeenCalledTimes(2);
    services.toggleFullscreen.mockRejectedValueOnce(new Error("no compositor"));
    await press("F11", {});
    // A warning: in the notice strip at the top (TASK-000085).
    expect(
      within(screen.getByRole("region", { name: "Notices" })).getByRole("status"),
    ).toHaveTextContent("Could not toggle fullscreen: no compositor");
  });
});

describe("global shortcuts are stopped before the terminal (F-M2-T-01)", () => {
  // The terminal (xterm) reads keydown on an element inside the terminal area. The app's window listener must run
  // in the capture phase and stop every app shortcut there, or the shell would receive the keys as well.
  // Ctrl+N goes to the shell from a terminal (its own test below); the one-panel focus keys are unbound by default;
  // the Documents window's terminal key acts in that window only (TASK-000100).
  type Stopped = Exclude<
    ShortcutAction,
    | "newDocument"
    | "focusPersonal"
    | "focusExplorer"
    | "focusDocuments"
    | "documentsTerminal"
    | DocumentAction
  >;
  const KEYS: Record<Stopped, KeyboardEventInit> = {
    openFolder: { key: "N", ctrlKey: true, shiftKey: true },
    toggleExplorer: { key: "B", ctrlKey: true, shiftKey: true },
    // After Ctrl+Shift+B: it shows the hidden Explorer again.
    searchInFiles: { key: "H", ctrlKey: true, shiftKey: true },
    // From the focused Personal pane to the next / previous shown panel (T-INV-56).
    nextPanel: { key: "F6" },
    previousPanel: { key: "F6", shiftKey: true },
    toggleDocuments: { key: "D", ctrlKey: true, shiftKey: true },
    previousProject: { key: "PageUp", ctrlKey: true, shiftKey: true },
    nextProject: { key: "PageDown", ctrlKey: true, shiftKey: true },
    // Before Ctrl+Shift+Enter: with the Personal pane zoomed, the Claude pane is shown again first (a timeout).
    focusClaude: { key: "T", ctrlKey: true, shiftKey: true },
    zoomTerminal: { key: "Enter", ctrlKey: true, shiftKey: true },
    toggleFullscreen: { key: "F11" },
    fontBigger: { key: "=", ctrlKey: true },
    fontSmaller: { key: "-", ctrlKey: true },
    fontReset: { key: "0", ctrlKey: true },
    zoomIn: { key: "=", ctrlKey: true, altKey: true },
    zoomOut: { key: "-", ctrlKey: true, altKey: true },
    zoomReset: { key: "0", ctrlKey: true, altKey: true },
    // Before Ctrl+P: the palette it opens owns the keyboard.
    openSettings: { key: ",", ctrlKey: true },
    // Off by default (T-INV-48): bound to their suggested keys for this test.
    nextDecision: { key: "n", code: "KeyN", ctrlKey: true, altKey: true },
    decisionInbox: { key: "i", code: "KeyI", ctrlKey: true, altKey: true },
    documentsWindow: { key: "d", code: "KeyD", ctrlKey: true, altKey: true },
    quickOpen: { key: "p", code: "KeyP", ctrlKey: true },
  };

  it("every app shortcut runs its action and never reaches a listener in the terminal area", async () => {
    setShortcutOverrides(SUGGESTED_SHORTCUTS as Record<string, string>);
    onTestFinished(() => setShortcutOverrides({}));
    const { services } = renderApp(["/w/a", "/w/b"]);
    await openFolders(2); // the picker queue is now empty: Ctrl+Shift+N opens it and gets "cancelled"
    const zoomed = () =>
      activeView().querySelector<HTMLElement>(".terminal--zoomed")?.dataset.terminalRole ?? null;
    /** A value that changes when the action has run. */
    const panel = () => panelOf(activeView().dataset.projectId!, document.activeElement);
    const effect: Record<Stopped, () => unknown> = {
      openFolder: () => services.pickDirectory.mock.calls.length,
      toggleExplorer: () => width("explorer"),
      searchInFiles: () => width("explorer"),
      nextPanel: panel,
      previousPanel: panel,
      toggleDocuments: () => width("documents"),
      previousProject: selected,
      nextProject: selected,
      zoomTerminal: zoomed,
      focusClaude: () =>
        document.activeElement?.closest<HTMLElement>("[data-terminal-role]")?.dataset.terminalRole,
      toggleFullscreen: () => services.toggleFullscreen.mock.calls.length,
      fontBigger: () => services.adjustFontSize.mock.calls.length,
      fontSmaller: () => services.adjustFontSize.mock.calls.length,
      fontReset: () => services.adjustFontSize.mock.calls.length,
      zoomIn: () => services.adjustZoom.mock.calls.length,
      zoomOut: () => services.adjustZoom.mock.calls.length,
      zoomReset: () => services.adjustZoom.mock.calls.length,
      quickOpen: () => screen.queryAllByRole("dialog", { name: "Quick open" }).length,
      openSettings: () => services.openSettings.mock.calls.length,
      nextDecision: () => services.openNextDecision.mock.calls.length,
      decisionInbox: () => services.openDecisionInbox.mock.calls.length,
      documentsWindow: () => services.openDocumentsWindow.mock.calls.length,
    };

    // Each Claude pane gets the input xterm would put there (no xterm in these tests): Ctrl+Shift+T focuses it.
    for (const section of document.querySelectorAll('[data-terminal-role="claude"]')) {
      const input = document.createElement("textarea");
      input.className = "xterm-helper-textarea";
      section.appendChild(input);
    }
    for (const action of Object.keys(KEYS) as Stopped[]) {
      const init = { ...KEYS[action], bubbles: true, cancelable: true };
      const keyLike = { key: "", ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
      expect(matchShortcut({ ...keyLike, ...init }), action).toBe(action);

      // The focused pane is the one Ctrl+Shift+Enter zooms.
      const pane = within(activeView()).getByRole("region", { name: "Personal" });
      pane.focus();
      const target = pane.querySelector<HTMLElement>(".terminal__placeholder")!;
      const seen = vi.fn();
      target.addEventListener("keydown", seen);
      pane.addEventListener("keydown", seen); // bubble phase, on the way up from the target
      const before = effect[action]();
      const event = new KeyboardEvent("keydown", init);
      await act(async () => {
        target.dispatchEvent(event);
      });
      target.removeEventListener("keydown", seen);
      pane.removeEventListener("keydown", seen);

      expect(seen, action).not.toHaveBeenCalled();
      expect(event.defaultPrevented, action).toBe(true);
      expect(effect[action](), action).not.toEqual(before);
    }
  });
});

describe("keyboard and terminal defaults (T-INV-56)", () => {
  const keyOn = async (target: Element, init: KeyboardEventInit) => {
    const event = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
    await act(async () => {
      target.dispatchEvent(event);
    });
    return event;
  };
  const ctrlN = { key: "n", code: "KeyN", ctrlKey: true };
  const projectId = () => activeView().dataset.projectId!;
  const focusedPanel = () => panelOf(projectId(), document.activeElement);

  it("Ctrl+N in a terminal goes to the shell; elsewhere it is a new document (DEC-000015 ctrl_pn)", async () => {
    const { services } = renderApp(["/w/a"]);
    await openFolders(1);
    const pane = within(activeView()).getByRole("region", { name: "Personal" });
    const target = pane.querySelector<HTMLElement>(".terminal__placeholder")!;
    const seen = vi.fn();
    target.addEventListener("keydown", seen);
    const inTerminal = await keyOn(target, ctrlN);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(inTerminal.defaultPrevented).toBe(false);
    expect(services.newDocument).not.toHaveBeenCalled();
    // Ctrl+P stays Kodare's in a terminal (D-032).
    await keyOn(target, { key: "p", code: "KeyP", ctrlKey: true });
    expect(seen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("dialog", { name: "Quick open" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Go to file" }), { key: "Escape" });

    const elsewhere = await keyOn(within(activeView()).getByRole("tab", { name: "Files" }), ctrlN);
    expect(elsewhere.defaultPrevented).toBe(true);
    expect(services.newDocument).toHaveBeenCalledTimes(1);
    // Remapped, the action still leaves its keys to a focused terminal.
    try {
      setShortcutOverrides({ newDocument: "Ctrl+Alt+N" });
      await keyOn(target, { key: "n", ctrlKey: true, altKey: true });
      expect(services.newDocument).toHaveBeenCalledTimes(1);
    } finally {
      setShortcutOverrides({});
    }
  });

  it("F6 / Shift+F6 cycle the shown panels; hiding the focused panel gives a terminal the focus (UX-01)", async () => {
    renderApp(["/w/a"]);
    await openFolders(1);
    // Without hosts the Documents panel holds nothing to focus: F6 passes over it.
    await press("F6", {});
    expect(focusedPanel()).toBe("explorer");
    await press("F6", {});
    expect(focusedPanel()).toBe("claude");
    await press("F6", {});
    expect(focusedPanel()).toBe("personal");
    await press("F6", {});
    expect(focusedPanel()).toBe("explorer");
    await press("F6", { shiftKey: true });
    expect(focusedPanel()).toBe("personal");
    await press("F6", { shiftKey: true });
    expect(focusedPanel()).toBe("claude");

    await press("F6", { shiftKey: true });
    expect(focusedPanel()).toBe("explorer");
    await press("B");
    expect(width("explorer")).toBe("collapsed");
    expect(focusedPanel()).toBe("claude");
    // Hiding a panel that does not have the focus leaves the focus alone.
    await press("F6", {});
    expect(focusedPanel()).toBe("personal");
    await press("D");
    expect(focusedPanel()).toBe("personal");
  });

  it("`>` in Ctrl+P lists the actions with their keys and runs one where the focus was (UX-02)", async () => {
    renderApp(["/w/a"]);
    await openFolders(1);
    const pane = within(activeView()).getByRole("region", { name: "Personal" });
    pane.focus();
    await keyOn(pane, { key: "p", code: "KeyP", ctrlKey: true });
    const input = screen.getByRole("combobox", { name: "Go to file" });
    fireEvent.change(input, { target: { value: ">zoom focused" } });
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual([
      "Zoom the focused terminalCtrl+Shift+Enter",
    ]);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(screen.queryByRole("dialog", { name: "Quick open" })).toBeNull();
    expect(pane).toHaveClass("terminal--zoomed");
    expect(pane).toHaveFocus();
  });

  it("the one-panel actions (unbound by default) show a hidden panel and focus it", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
    try {
      renderApp(["/w/a"]);
      await openFolders(1);
      await press("B");
      expect(width("explorer")).toBe("collapsed");
      await press("P", { ctrlKey: true });
      const input = screen.getByRole("combobox", { name: "Go to file" });
      fireEvent.change(input, { target: { value: ">focus the explorer" } });
      await act(async () => {
        fireEvent.keyDown(input, { key: "Enter" });
      });
      await act(async () => {
        vi.runOnlyPendingTimers();
      });
      expect(width("explorer")).toBe("260px");
      expect(focusedPanel()).toBe("explorer");
      expect(within(activeView()).getByRole("tab", { name: "Files" })).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it("the document commands run from the palette on the project's documents; their keys never leave a terminal (T-INV-64)", async () => {
    const documentCommand = vi.fn();
    renderApp(["/w/a"], undefined, { documentCommand });
    await openFolders(1);
    const pane = within(activeView()).getByRole("region", { name: "Personal" });
    pane.focus();
    // Ctrl+W, Ctrl+S, Ctrl+PageDown reach the shell untouched.
    for (const init of [
      { key: "w", code: "KeyW", ctrlKey: true },
      { key: "s", code: "KeyS", ctrlKey: true },
      { key: "PageDown", ctrlKey: true },
    ])
      expect((await keyOn(pane, init)).defaultPrevented, init.key).toBe(false);
    expect(documentCommand).not.toHaveBeenCalled();
    await keyOn(pane, { key: "p", code: "KeyP", ctrlKey: true });
    const input = screen.getByRole("combobox", { name: "Go to file" });
    fireEvent.change(input, { target: { value: ">close the document" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      "Close the document tabCtrl+W",
    ]);
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(documentCommand).toHaveBeenCalledWith(activeView().dataset.projectId, "closeDocument");
  });
});

describe("tab markers (AC-M2-24)", () => {
  it("show a running job and unseen output per project; activating a tab clears its unseen marker", async () => {
    const services = {
      pickDirectory: vi.fn(async () => null),
      toggleFullscreen: vi.fn(async () => {}),
      adjustFontSize: vi.fn(),
    };
    const store = createProjectStore(new FakeBackend());
    const activity = createActivityStore();
    linkActivity(activity, store);
    render(<App store={store} services={services} activity={activity} />);
    const one = (await act(() => store.getState().open("/x/one")))!;
    await act(() => store.getState().open("/x/two"));
    expect(screen.queryByRole("img", { name: /command is running|New output/ })).toBeNull();

    act(() => {
      activity.getState().setBusy(one, "claude", true);
      activity.getState().markUnseen(one);
    });
    expect(screen.getByRole("img", { name: "A command is running in one" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "New output in one" })).toBeInTheDocument();
    // The tab label itself is unchanged (E2E reads it).
    expect(screen.getByRole("button", { name: "one" })).toHaveTextContent(/^one$/);
    // Keyboard and screen-reader users get the markers as the tab's description (F-T-M2-07-05).
    // (jsdom's description computation skips the referenced labels, so the references are checked directly.)
    const describedBy = screen
      .getByRole("button", { name: "one" })
      .getAttribute("aria-describedby");
    expect(
      describedBy!.split(" ").map((id) => document.getElementById(id)?.getAttribute("aria-label")),
    ).toEqual(["A command is running in one", "New output in one"]);

    fireEvent.click(screen.getByRole("button", { name: "one" }));
    expect(screen.queryByRole("img", { name: "New output in one" })).toBeNull();
    expect(screen.getByRole("img", { name: "A command is running in one" })).toBeInTheDocument();
    act(() => activity.getState().setBusy(one, "claude", false));
    expect(screen.queryByRole("img", { name: /command is running/ })).toBeNull();
  });
});

describe("Claude Code waiting in a background project (T-INV-19, WB-01)", () => {
  it("marks the tab and says it in the statusbar until the project is activated or Claude goes on", async () => {
    const liveRegion = () => document.querySelector(".statusbar [aria-live='polite']");
    const store = createProjectStore(new FakeBackend());
    const claudeWaiting = createClaudeWaiting({
      isActive: (id) => store.getState().activeId === id,
    });
    linkClaudeWaiting(claudeWaiting, store);
    const services = {
      pickDirectory: vi.fn(async () => null),
      toggleFullscreen: vi.fn(async () => {}),
      adjustFontSize: vi.fn(),
      claudeWaiting,
    };
    render(<App store={store} services={services} />);
    const one = (await act(() => store.getState().open("/x/one")))!;
    await act(() => store.getState().open("/x/two"));
    const asking = {
      state: "asking" as const,
      event: "PermissionRequest",
      detail: null,
      sessionId: "s",
      backgroundTasks: null,
      at: 1,
      usage: null,
    };
    act(() => claudeWaiting.getState().report(one, asking));
    const marker = screen.getByRole("img", { name: "Claude Code is asking you in one" });
    expect(
      screen.getByRole("button", { name: "one" }).getAttribute("aria-describedby")!.split(" "),
    ).toContain(marker.id);
    expect(liveRegion()).toHaveTextContent("Claude: asking in one");
    // The field is a button to that project (T-INV-51), its details as the description.
    expect(
      screen.getByRole("button", { name: "Claude: asking in one" }),
    ).toHaveAccessibleDescription("one: Claude Code is asking you (a question or a permission)");

    // Claude Code goes on: gone.
    act(() =>
      claudeWaiting.getState().report(one, { ...asking, state: "busy", event: "PreToolUse" }),
    );
    expect(screen.queryByRole("img", { name: /Claude Code is/ })).toBeNull();
    // It finishes: waiting; activating the project clears it, and it stays cleared once left again.
    act(() => claudeWaiting.getState().report(one, { ...asking, state: "idle", event: "Stop" }));
    expect(
      screen.getByRole("img", { name: "Claude Code is waiting for you in one" }),
    ).toBeVisible();
    expect(liveRegion()).toHaveTextContent("Claude: waiting in one");
    // The statusbar's field activates it (T-INV-51).
    fireEvent.click(screen.getByRole("button", { name: "Claude: waiting in one" }));
    expect(store.getState().activeId).toBe(one);
    expect(screen.queryByRole("img", { name: /Claude Code is/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "two" }));
    expect(screen.queryByRole("img", { name: /Claude Code is/ })).toBeNull();
    expect(liveRegion()).toHaveTextContent(/^$/);
  });
});

describe("dragging (AC-M1-01, AC-M1-27)", () => {
  async function setup() {
    renderApp(["/w/a"]);
    await openFolders(1);
  }

  it("the Explorer and Documents boundaries change their panel's width", async () => {
    await setup();
    await drag("Resize Explorer", ramp(100)); // 260 + 100
    expect(width("explorer")).toBe("360px");
    await drag("Resize Documents", ramp(-100)); // dragging left widens Documents: 520 + 100
    expect(width("documents")).toBe("620px");
  });

  it("the terminal boundary changes the split", async () => {
    await setup();
    // centre 800 px → 796 px for terminals; split 0.6 → upper round(477.6) = 478; +100 → 578 / 218
    const upper = within(activeView()).getByRole("region", { name: "Claude Code" });
    expect(upper.style.height).toBe("478px");
    await drag("Resize terminals", [
      [0, 50],
      [0, 100],
    ]);
    expect(upper.style.height).toBe("578px");
    expect(within(activeView()).getByRole("region", { name: "Personal" }).style.height).toBe(
      "218px",
    );
  });

  it("a panel collapsed mid-gesture reopens when the pointer moves back out in the same gesture", async () => {
    // Review F-T-M1-06-01: the handle element must survive the collapse.
    await setup();
    const handle = await drag(
      "Resize Explorer",
      [...ramp(-200), [-100, 0], [100, 0]], // collapse at 60 px, then back to 160, then 360
      false,
    );
    expect(width("explorer")).toBe("360px");
    expect(within(activeView()).getByRole("separator", { name: "Resize Explorer" })).toBe(handle);
    await act(async () => {
      fireEvent.pointerUp(window, { buttons: 0 });
    });
  });

  it("an edge drag in small steps follows the pointer to the drop width", async () => {
    await setup();
    await drag("Resize Explorer", ramp(-200)); // 60 px → collapsed
    expect(width("explorer")).toBe("collapsed");
    await drag("Open Explorer", ramp(300)); // from the left edge: 0 → 300
    expect(width("explorer")).toBe("300px");

    await drag("Resize Documents", ramp(500)); // 520 - 500 = 20 → collapsed
    expect(width("documents")).toBe("collapsed");
    await drag("Open Documents", ramp(-250)); // from the right edge: 0 → 250
    expect(width("documents")).toBe("250px");
  });

  it("showing a collapsed panel with its toggle restores the width it had before the drag", async () => {
    await setup();
    await drag("Resize Documents", ramp(450));
    expect(width("documents")).toBe("collapsed");
    await press("D");
    expect(width("documents")).toBe("520px");
  });

  it("a toggle pressed mid-drag is kept by later moves", async () => {
    // Review F-T-M1-06-05
    await setup();
    await drag("Resize Explorer", [[20, 0]], false);
    await press("D");
    await act(async () => {
      fireEvent.pointerMove(window, { buttons: 1, clientX: 540, clientY: 400 });
      fireEvent.pointerUp(window, { buttons: 0 });
    });
    expect(width("explorer")).toBe("300px");
    expect(width("documents")).toBe("collapsed");
  });

  it("moves after the button was released elsewhere do not resize", async () => {
    // Review F-T-M1-06-06
    await setup();
    await drag("Resize Explorer", [[20, 0]], false);
    await act(async () => {
      fireEvent.pointerMove(window, { buttons: 0, clientX: 600, clientY: 400 }); // release was missed
      fireEvent.pointerMove(window, { buttons: 1, clientX: 700, clientY: 400 });
    });
    expect(width("explorer")).toBe("280px");
  });
});

describe("quick open (AC-M3-40, -42)", () => {
  const palette = () => screen.queryByRole("dialog", { name: "Quick open" });
  const ctrlP = (target: Element, init: KeyboardEventInit = { key: "p", code: "KeyP" }) =>
    act(async () => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { ...init, ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });

  it("Ctrl+P from a terminal opens the palette; Esc closes it and the focus returns", async () => {
    const { services } = renderApp(["/w/a"]);
    await openFolders(1);
    const pane = within(activeView()).getByRole("region", { name: "Personal" });
    pane.focus();
    await ctrlP(pane);
    expect(palette()).not.toBeNull();
    const input = screen.getByRole("combobox", { name: "Go to file" });
    expect(input).toHaveFocus();
    // The last list at once (none yet), then the fresh one; recents first for an empty query.
    await waitFor(() =>
      expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
        "guide.mddocsrecent",
        "README.md",
        "main.rssrc",
        "util.rssrc/lib",
      ]),
    );
    expect(services.quickOpen.refresh).toHaveBeenCalledWith(expect.any(String));
    fireEvent.keyDown(input, { key: "Escape" });
    expect(palette()).toBeNull();
    expect(pane).toHaveFocus();
  });

  it("a non-Latin layout's Ctrl+P (KeyP) opens it too; a click outside closes it", async () => {
    renderApp(["/w/a"]);
    await openFolders(1);
    await ctrlP(document.body, { key: "з", code: "KeyP" });
    expect(palette()).not.toBeNull();
    fireEvent.mouseDown(document.querySelector(".quick-open__backdrop")!);
    expect(palette()).toBeNull();
  });

  it("typing filters with highlights; ↓ and Enter choose; name:42 passes the line", async () => {
    const { services, store } = renderApp(["/w/a"]);
    await openFolders(1);
    await ctrlP(document.body);
    const input = screen.getByRole("combobox", { name: "Go to file" });
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(4));
    fireEvent.change(input, { target: { value: "rs:42" } });
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.querySelector(".quick-open__name")!.textContent)).toEqual([
      "main.rs",
      "util.rs",
    ]);
    expect([...options[0]!.querySelectorAll("mark")].map((m) => m.textContent).join("")).toBe("rs");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(options[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(services.quickOpen.choose).toHaveBeenCalledWith(
      store.getState().activeId,
      "src/lib/util.rs",
      42,
    );
    expect(palette()).toBeNull();
  });

  it("a click outside closes it without a blur, so the focus stays where it went back (F-T-M3-12-05)", async () => {
    renderApp(["/w/a"]);
    await openFolders(1);
    const pane = within(activeView()).getByRole("region", { name: "Personal" });
    pane.focus();
    await ctrlP(pane);
    const backdrop = document.querySelector(".quick-open__backdrop")!;
    expect(fireEvent.mouseDown(backdrop)).toBe(false); // default prevented: no blur to <body>
    expect(palette()).toBeNull();
    expect(pane).toHaveFocus();
  });

  it("shows the last list at once; the cap notice stays with No matching files (AC-M3-42, F-T-M3-12-13)", async () => {
    const { services } = renderApp(["/w/a"]);
    services.quickOpen.last = () => ({ files: ["old.md"], limited: true });
    let resolve: (f: FileList) => void = () => undefined;
    services.quickOpen.refresh.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    await openFolders(1);
    await ctrlP(document.body);
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["old.md"]);
    expect(
      within(palette()!).getByText("Not every file is listed (more than 50,000)."),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByRole("combobox", { name: "Go to file" }), {
      target: { value: "zzz" },
    });
    expect(within(palette()!).getByText("No matching files")).toBeInTheDocument();
    expect(
      within(palette()!).getByText("Not every file is listed (more than 50,000)."),
    ).toBeInTheDocument();
    await act(async () => resolve({ files: ["new.md"], limited: false }));
    fireEvent.change(screen.getByRole("combobox", { name: "Go to file" }), {
      target: { value: "" },
    });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["new.md"]);
  });

  it("while open: Ctrl+P returns to the field, other shortcuts wait; a project switch closes it (F-T-M3-12-06, -07)", async () => {
    const { store } = renderApp(["/w/a", "/w/b"]);
    await openFolders(2);
    await ctrlP(document.body);
    const input = screen.getByRole("combobox", { name: "Go to file" });
    input.blur();
    await ctrlP(document.body);
    expect(input).toHaveFocus();
    const before = store.getState().activeId;
    await act(async () => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "PageUp",
          ctrlKey: true,
          shiftKey: true,
          bubbles: true,
        }),
      );
    });
    expect(store.getState().activeId).toBe(before);
    expect(palette()).not.toBeNull();
    act(() => store.getState().switchRelative(-1));
    expect(palette()).toBeNull();
  });

  it("the selection stays on a row when the list arrives or shrinks; Enter while composing does nothing (F-T-M3-12-08, -09)", async () => {
    const { services } = renderApp(["/w/a"]);
    let resolve: (f: FileList) => void = () => undefined;
    services.quickOpen.refresh.mockImplementationOnce(() => new Promise((r) => (resolve = r)));
    await openFolders(1);
    await ctrlP(document.body);
    const input = screen.getByRole("combobox", { name: "Go to file" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    await act(async () => resolve(FILES));
    expect(screen.getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(services.quickOpen.choose).not.toHaveBeenCalled();
    expect(palette()).not.toBeNull();
  });

  it("no matches says so", async () => {
    renderApp(["/w/a"]);
    await openFolders(1);
    await ctrlP(document.body);
    fireEvent.change(screen.getByRole("combobox", { name: "Go to file" }), {
      target: { value: "zzzz" },
    });
    await waitFor(() =>
      expect(within(palette()!).getByRole("status")).toHaveTextContent("No matching files"),
    );
  });
});

describe("shortcut review fixes (M3 milestone)", () => {
  const key = (init: KeyboardEventInit) =>
    act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
      );
    });

  it("Ctrl+P and Ctrl+N do nothing while a modal dialog is open (F-M3-T-06)", async () => {
    const { services } = renderApp(["/w/a"]);
    await openFolders(1);
    const dialog = render(
      <Dialog role="dialog" labelId="q" onEscape={() => {}}>
        <p id="q">Question</p>
      </Dialog>,
    );
    await key({ key: "p", code: "KeyP", ctrlKey: true });
    await key({ key: "n", code: "KeyN", ctrlKey: true });
    expect(screen.queryByRole("dialog", { name: "Quick open" })).toBeNull();
    expect(services.newDocument).not.toHaveBeenCalled();
    dialog.unmount();
    await key({ key: "n", code: "KeyN", ctrlKey: true });
    expect(services.newDocument).toHaveBeenCalledTimes(1);
  });

  it("no panel toggles behind a modal dialog: a close question's save dialog must stay (F-T-M4-06-07)", async () => {
    const { store } = renderApp(["/w/a"]);
    await openFolders(1);
    const dialog = render(
      <Dialog role="dialog" labelId="q" onEscape={() => {}}>
        <p id="q">Question</p>
      </Dialog>,
    );
    await key({ key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    expect(store.getState().projects[0]!.state.layout.documentsVisible).toBe(true);
    dialog.unmount();
    await key({ key: "D", code: "KeyD", ctrlKey: true, shiftKey: true });
    expect(store.getState().projects[0]!.state.layout.documentsVisible).toBe(false);
  });

  it("a modal dialog keeps the focus: a click beside it, or focus moved behind it, comes back (F-T-M4-06-02)", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    const dialog = render(
      <Dialog role="dialog" labelId="q" onEscape={() => {}}>
        <p id="q">Question</p>
        <button type="button">Answer</button>
      </Dialog>,
    );
    const backdrop = document.querySelector(".dialog__backdrop")!;
    expect(fireEvent.mouseDown(backdrop)).toBe(false); // default prevented: the focus stays
    act(() => outside.focus());
    expect(screen.getByRole("button", { name: "Answer" })).toHaveFocus();
    dialog.unmount();
    act(() => outside.focus());
    expect(outside).toHaveFocus();
    outside.remove();
  });

  it("Ctrl+N shows a hidden Documents panel (F-M3-T-07)", async () => {
    const { store } = renderApp(["/w/a"]);
    await openFolders(1);
    const id = store.getState().activeId!;
    act(() => store.getState().updateLayout(id, (l) => ({ ...l, documentsVisible: false })));
    await key({ key: "n", code: "KeyN", ctrlKey: true });
    expect(store.getState().projects[0]!.state.layout.documentsVisible).toBe(true);
  });

  it("Dvorak's physical P key types l: Ctrl+L stays the shell's (F-M3-T-08)", () => {
    const base = { ctrlKey: true, shiftKey: false, altKey: false, metaKey: false };
    expect(matchShortcut({ ...base, key: "l", code: "KeyP" })).toBeNull();
    expect(matchShortcut({ ...base, key: "з", code: "KeyP" })).toBe("quickOpen");
  });
});

describe("left panel tabs (T-M9-02, AC-M9-04)", () => {
  it("switches Files | Workspace per project, keeps both mounted and saves the choice", async () => {
    const { store } = renderApp(["/p/a", "/p/b"]);
    await openFolders(2);
    const tab = (name: string) => within(activeView()).getByRole("tab", { name });
    expect(tab("Files")).toHaveAttribute("aria-selected", "true");
    fireEvent.click(tab("Workspace"));
    expect(tab("Workspace")).toHaveAttribute("aria-selected", "true");
    const panels = within(activeView()).getAllByRole("tabpanel", { hidden: true });
    expect(panels.map((p) => p.hidden)).toEqual([true, false]); // Files stays mounted, hidden
    const active = store.getState().activeId!;
    expect(store.getState().projects.find((p) => p.id === active)!.state.workspace.tab).toBe(
      "workspace",
    );
    // The other project keeps its own tab; arrow keys move between the tabs.
    store.getState().switchRelative(-1);
    await act(async () => undefined);
    expect(tab("Files")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tab("Files"), { key: "ArrowRight" });
    expect(tab("Workspace")).toHaveAttribute("aria-selected", "true");
    expect(tab("Workspace")).toHaveFocus();
  });

  it("a hidden tab stays laid out in the shown one's box, so its scroll positions are kept (F-M9-R-06)", async () => {
    renderApp(["/p/a"]);
    await openFolders(1);
    const panels = within(activeView()).getAllByRole("tabpanel", { hidden: true });
    // One box for all the panels: a hidden one has the shown one's size (no scroll position clamped).
    const box = panels[0]!.parentElement!;
    expect(box).toHaveClass("panel__tabpanels");
    expect(panels.every((p) => p.parentElement === box)).toBe(true);
    // jsdom computes no styles: the rules are read from the stylesheets. base.css hides `[hidden]` with
    // `display: none !important` (the layout and the scroll positions would be lost); the tab panel's rule wins.
    const fs = (await import(/* @vite-ignore */ ["node", "fs"].join(":"))) as {
      readFileSync(p: string, enc: string): string;
    };
    const css = (path: string) => fs.readFileSync(path, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const rule = (text: string, selector: string) =>
      new RegExp(`(^|\\n)${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`).exec(
        text,
      )?.[2] ?? "";
    expect(rule(css("src/styles/base.css"), "[hidden]")).toContain("display: none !important;");
    const hidden = rule(css("src/styles/shell.css"), ".panel__tabpanel[hidden]");
    expect(hidden).toContain("display: flex !important;");
    expect(hidden).toContain("visibility: hidden;");
    expect(hidden).toContain("inset: 0;");
    expect(rule(css("src/styles/shell.css"), ".panel__tabpanels")).toContain("position: relative;");
  });
});

describe("widget tabs (F14-04)", () => {
  it("Activity and Changelog get tabs of their own after Files | Workspace; Workspace keeps the rest", async () => {
    const widget = (id: "git" | "activity" | "changelog", title: string) => {
      const source = createSource<string>({ fetch: async () => `${title} body`, interval: null });
      return defineWidget<string>({
        id,
        title,
        source: () => source,
        emptyText: "",
        Body: ({ data }) => <p>{data}</p>,
      });
    };
    const settings = createGlobalSettingsStore();
    settings.setState({
      settings: {
        explorer: { exclude: [], showExcluded: false },
        workspace: {
          widgets: [
            { id: "git", visible: true },
            { id: "activity", visible: true },
            { id: "changelog", visible: false },
          ],
          agents: { max: 10, showCompleted: false },
          github: { notifications: true, showOwner: true },
        },
      } as unknown as EffectiveSettings,
    });
    renderApp(["/p/a"], {
      widgets: [
        widget("git", "Git"),
        widget("activity", "Activity"),
        widget("changelog", "Changelog"),
      ],
      settings,
      openFile: vi.fn(),
    });
    await openFolders(1);
    const tabs = within(activeView())
      .getAllByRole("tab")
      .map((t) => t.textContent);
    expect(tabs).toEqual(["Files", "Workspace", "Activity"]); // Changelog is hidden in settings
    fireEvent.click(within(activeView()).getByRole("tab", { name: "Workspace" }));
    const workspace = within(activeView()).getByRole("tabpanel", { name: "Workspace" });
    expect(within(workspace).queryByRole("region", { name: /Activity/ })).toBeNull();
    expect(within(workspace).getByRole("region", { name: /Git/ })).toBeInTheDocument();
    fireEvent.click(within(activeView()).getByRole("tab", { name: "Activity" }));
    const panel = within(activeView()).getByRole("tabpanel", { name: "Activity" });
    await waitFor(() => expect(panel).toHaveTextContent("Activity body"));
    expect(within(panel).queryByRole("button", { name: /Activity/, expanded: true })).toBeNull();
  });
});

describe("the Tasks tab (T-TASK-d)", () => {
  it("comes after Workspace with the In Progress badge once the AI workspace has tasks/; off in the settings, none", async () => {
    const f = fakeTasks(tasksSummary([], { unavailable: { reason: "noFolder", detail: null } }));
    await f.tasks.getState().start();
    const settings = createGlobalSettingsStore();
    const widgetsWith = (visible: boolean) => ({
      settings: {
        explorer: { exclude: [], showExcluded: false },
        workspace: {
          widgets: [{ id: "tasks", visible }],
          agents: { max: 10, showCompleted: false },
          github: { notifications: true, showOwner: true },
        },
      } as unknown as EffectiveSettings,
    });
    settings.setState(widgetsWith(true));
    const services = { tasks: f.tasks, projectName: () => "a", openTask: vi.fn() };
    const { store } = renderApp(["/p/a"], {
      widgets: [tasksWidget(services)],
      settings,
      openFile: vi.fn(),
      tasks: { store: f.tasks, tab: tasksTab(services) },
    });
    await openFolders(1);
    const id = store.getState().activeId!;
    await act(async () => f.tasks.getState().track(id));
    const tabs = () =>
      within(activeView())
        .getAllByRole("tab")
        .map((t) => t.textContent);
    expect(tabs()).toEqual(["Files", "Workspace"]);
    act(() => f.push(tasksSummary(tasksOf("in_progress", "in_progress", "todo")), id));
    expect(tabs()).toEqual(["Files", "Workspace", "Tasks2"]);
    const tab = within(activeView()).getByRole("tab", { name: /^Tasks/ });
    expect(within(tab).getByRole("img", { name: "2 tasks in progress" })).toBeInTheDocument();
    fireEvent.click(tab);
    const panel = within(activeView()).getByRole("tabpanel", { name: /^Tasks/ });
    expect(within(panel).getByRole("region", { name: /^In Progress/ })).toBeInTheDocument();
    expect(store.getState().projects[0]!.state.workspace.tab).toBe("tasks");
    // The widget stays in the Workspace tab.
    fireEvent.click(within(activeView()).getByRole("tab", { name: "Workspace" }));
    const workspace = within(activeView()).getByRole("tabpanel", { name: "Workspace" });
    expect(within(workspace).getByRole("region", { name: /Tasks/ })).toBeInTheDocument();
    // Turned off in the settings (a list from before TASK-000051, the tab follows its widget): neither.
    act(() => settings.setState(widgetsWith(false)));
    expect(tabs()).toEqual(["Files", "Workspace"]);
    expect(within(workspace).queryByRole("region", { name: /Tasks/ })).toBeNull();
    // TASK-000051: the Tasks tab is shown on its own, without the widget.
    const tabOnly = widgetsWith(false);
    tabOnly.settings.workspace.widgets = [
      { id: "tasks", visible: false },
      { id: "tasksTab", visible: true },
    ];
    act(() => settings.setState(tabOnly));
    expect(tabs()).toEqual(["Files", "Workspace", "Tasks2"]);
    expect(within(workspace).queryByRole("region", { name: /Tasks/ })).toBeNull();
  });
});

describe("the Decisions tab (TASK-000052)", () => {
  it("comes after Workspace and Tasks with the pending badge once the AI workspace has decisions/; the widget stays", async () => {
    const empty = (over: Partial<DecisionsSummary> = {}): DecisionsSummary => ({
      revision: 1,
      unavailable: null,
      counts: {
        pending: 0,
        blocking: 0,
        answered: 0,
        superseded: 0,
        withdrawn: 0,
        invalid: 0,
        incomplete: 0,
        archived: 0,
      },
      entries: [],
      ...over,
    });
    let onUpdate: ((u: DecisionsUpdate) => void) | null = null;
    const decisions = createDecisionsStore({
      listen: async (cb) => {
        onUpdate = cb;
      },
      list: async () => empty({ unavailable: { reason: "noFolder", detail: null } }),
      show: () => new Promise(() => undefined),
    });
    await decisions.getState().start();
    const settings = createGlobalSettingsStore();
    const widgetsWith = (visible: boolean) => ({
      settings: {
        explorer: { exclude: [], showExcluded: false },
        workspace: {
          widgets: [{ id: "decisions", visible }],
          agents: { max: 10, showCompleted: false },
          github: { notifications: true, showOwner: true },
        },
      } as unknown as EffectiveSettings,
    });
    settings.setState(widgetsWith(true));
    const services = { decisions, projectName: () => "a" };
    const { store } = renderApp(["/p/a"], {
      widgets: [decisionsWidget(services)],
      settings,
      openFile: vi.fn(),
      openView: vi.fn(),
      decisions,
      decisionsTab: decisionsTab(services),
    });
    await openFolders(1);
    const id = store.getState().activeId!;
    await act(async () => decisions.getState().track(id));
    const tabs = () =>
      within(activeView())
        .getAllByRole("tab")
        .map((t) => t.textContent);
    // No decisions/ folder: no tab (the widget offers Initialize structure).
    expect(tabs()).toEqual(["Files", "Workspace"]);
    const pending = {
      id: "DEC-000001",
      status: "pending",
      title: "Pick a database",
      priority: "normal",
      blockedTasks: [],
      reasons: [],
    } as unknown as DecisionsSummary["entries"][number];
    act(() =>
      onUpdate?.({
        id,
        summary: empty({
          revision: 2,
          entries: [pending],
          counts: { ...empty().counts, pending: 1 },
        }),
      }),
    );
    // The badge on Workspace (the widget, D-161) and on the Decisions tab.
    expect(tabs()).toEqual(["Files", "Workspace1", "Decisions1"]);
    const tab = within(activeView()).getByRole("tab", { name: /^Decisions/ });
    expect(
      within(tab).getByRole("img", { name: "1 decision waiting for you" }),
    ).toBeInTheDocument();
    fireEvent.click(tab);
    const panel = within(activeView()).getByRole("tabpanel", { name: /^Decisions/ });
    expect(within(panel).getByRole("region", { name: "Waiting for you" })).toBeInTheDocument();
    expect(store.getState().projects[0]!.state.workspace.tab).toBe("decisions");
    // The widget stays in the Workspace tab.
    fireEvent.click(within(activeView()).getByRole("tab", { name: /^Workspace/ }));
    const workspace = within(activeView()).getByRole("tabpanel", { name: /^Workspace/ });
    expect(within(workspace).getByRole("region", { name: /^Decisions/ })).toBeInTheDocument();
    // Turned off in the settings (a list from before TASK-000051, the tab follows its widget): neither.
    act(() => settings.setState(widgetsWith(false)));
    expect(tabs()).toEqual(["Files", "Workspace1"]);
    expect(within(workspace).queryByRole("region", { name: /^Decisions/ })).toBeNull();
    // TASK-000051: each on its own — the tab without the widget, and the widget without the tab.
    const own = (widget: boolean, tab: boolean) => {
      const next = widgetsWith(widget);
      next.settings.workspace.widgets = [
        { id: "decisions", visible: widget },
        { id: "decisionsTab", visible: tab },
      ];
      return next;
    };
    act(() => settings.setState(own(false, true)));
    expect(tabs()).toEqual(["Files", "Workspace1", "Decisions1"]);
    expect(within(workspace).queryByRole("region", { name: /^Decisions/ })).toBeNull();
    act(() => settings.setState(own(true, false)));
    expect(tabs()).toEqual(["Files", "Workspace1"]);
    expect(within(workspace).getByRole("region", { name: /^Decisions/ })).toBeInTheDocument();
  });
});

describe("statusbar (T-M9-05, AC-M9-14)", () => {
  it("is shown with no project, with projects, a zoomed terminal and hidden panels", async () => {
    const { store } = renderApp(["/p/a"]);
    expect(screen.getByRole("contentinfo", { name: "Status bar" })).toBeInTheDocument();
    await openFolders(1);
    const id = store.getState().activeId!;
    act(() =>
      store.getState().updateLayout(id, (l) => ({
        ...l,
        zoomedTerminal: "claude",
        explorerVisible: false,
        documentsVisible: false,
      })),
    );
    expect(screen.getByRole("contentinfo", { name: "Status bar" })).toBeVisible();
  });

  it("its Git field shows the Workspace tab with the Git widget expanded (T-INV-51, D-196)", async () => {
    const repo: GitStatus = {
      kind: "repository",
      branch: "main",
      head: "abc1234",
      upstream: null,
      ahead: null,
      behind: null,
      staged: 0,
      unstaged: 0,
      untracked: 0,
      conflicted: 0,
      paths: [],
      more: 0,
      lastCommit: null,
      operation: null,
      unpushed: [],
      stashes: [],
      moreStashes: false,
      slow: false,
      untrackedSkipped: false,
    };
    const git = createSource<GitStatus>({ fetch: async () => repo, interval: null });
    const gitWidget = defineWidget<GitStatus>({
      id: "git",
      title: "Git",
      source: () => git,
      emptyText: "",
      Body: () => <p>Git body</p>,
    });
    const settings = createGlobalSettingsStore();
    settings.setState({
      settings: {
        explorer: { exclude: [], showExcluded: false },
        workspace: {
          widgets: [{ id: "git", visible: true }],
          agents: { max: 10, showCompleted: false },
          github: { notifications: true, showOwner: true },
        },
      } as unknown as EffectiveSettings,
    });
    const { store } = renderApp(
      ["/p/a"],
      { widgets: [gitWidget], settings, openFile: vi.fn() },
      { gitSource: () => git },
    );
    await openFolders(1);
    const id = store.getState().activeId!;
    act(() => {
      store.getState().updateLayout(id, (l) => ({ ...l, explorerVisible: false }));
      store.getState().setWidgetCollapsed(id, "git", true);
    });
    await act(async () => undefined);
    // Enter / Space (a click with detail 0): the tab, the widget expanded, the focus on its header.
    fireEvent.click(screen.getByRole("button", { name: "Git: main, clean" }));
    await act(async () => new Promise((r) => setTimeout(r, 0)));
    const state = store.getState().projects[0]!.state;
    expect(state.layout.explorerVisible).toBe(true);
    expect(within(activeView()).getByRole("tab", { name: "Workspace" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const header = within(activeView()).getByRole("button", { name: /Git/, expanded: true });
    expect(header).toHaveFocus();
  });
});
