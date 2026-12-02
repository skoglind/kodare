// T-M7-06 — the Decision Inbox window (AC-M7-09, -11, -12; D-164): the project header and switcher (open projects
// only, with their waiting counts), follow / pin, the list beside the decision (wide) or one at a time (narrow), the
// keyboard (arrows, Enter, Esc back to the row, Ctrl+W), the window options and the empty states.
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import type { DecisionAnswerOutcome, InboxSnapshot } from "../ipc/types";
import type { DecisionAutoStore } from "../state/decisionAuto";
import { decisionFile, detailOf, storeWith } from "../test/decisionFixtures";
import { createDecisionDrafts } from "../ui/documents/decision/drafts";
import { InboxApp, NARROW } from "./InboxApp";
import { createInboxState } from "./inboxState";

const blocking = detailOf();
const normal = detailOf({
  id: "DEC-000014",
  title: "Name of the export menu entry",
  decision: decisionFile({
    id: "DEC-000014",
    title: "Name of the export menu entry",
    priority: "normal",
    blocking: [],
  }),
  priority: "normal",
  blockedTasks: [],
  createdAt: "2026-11-27T10:00:00Z",
});
const answered = detailOf({
  id: "DEC-000013",
  title: "Wording of the empty-state message",
  decision: decisionFile({ id: "DEC-000013", title: "Wording of the empty-state message" }),
  status: "answered",
  lastEventAt: "2026-11-29T09:02:10+01:00",
});

const projects = [
  { id: "p1", name: "my-project", root: "/home/u/my-project" },
  { id: "p2", name: "kodare-site", root: "/home/u/kodare-site" },
];

const ANSWERED: DecisionAnswerOutcome = {
  kind: "answered",
  decisionId: "DEC-000012",
  answerFile: "DEC-000012.answer.yaml",
  answerVersion: 1,
  answerSha256: "a".repeat(64),
};

function setup(width = 1200, byProject: Record<string, unknown> = {}) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  const { store: decisions } = storeWith([normal, blocking, answered]);
  decisions.getState().track("p2");
  let push: (s: InboxSnapshot) => void = () => undefined;
  const services = {
    listen: vi.fn(async (cb: (s: InboxSnapshot) => void) => void (push = cb)),
    setOptions: vi.fn(async () => undefined),
    close: vi.fn(async () => undefined),
    drafts: vi.fn(async () => undefined),
    openFile: vi.fn(async () => undefined),
    openSettings: vi.fn(async (_projectId: string) => undefined),
  };
  const inbox = createInboxState(services);
  const pause = vi.fn();
  const reload = vi.fn();
  const auto = createStore(() => ({
    byProject,
    states: {},
    at: 0,
    pause,
    reload,
    set: vi.fn(),
    dispose: vi.fn(),
  })) as unknown as DecisionAutoStore;
  const answer = vi.fn(async () => ANSWERED);
  const answering = {
    drafts: createDecisionDrafts({ answer }),
    auto,
  };
  const send = (s: Partial<InboxSnapshot> = {}) =>
    act(() =>
      push({
        projects,
        active: "p1",
        request: null,
        alwaysOnTop: false,
        reopenAtStart: false,
        closeAsked: 0,
        ...s,
      }),
    );
  const view = render(
    <InboxApp inbox={inbox} decisions={decisions} answering={answering} auto={auto} />,
  );
  return { inbox, services, send, pause, reload, view, answering, answer };
}

const list = () => screen.getByRole("list", { name: "Decisions" });
const rows = () => within(list()).getAllByRole("button");
const titleOf = (row: HTMLElement) => row.querySelector(".decision-row__title")!.textContent;

beforeEach(() => {});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("InboxApp", () => {
  it("says it connects, then that no project is open", async () => {
    const { inbox, send } = setup();
    expect(screen.getByText("Connecting to Kodare…")).toBeTruthy();
    await act(() => inbox.getState().start());
    send({ projects: [], active: null });
    expect(screen.getByText("No project open")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("names the project and offers only the open projects, with their waiting counts", async () => {
    const { inbox, send } = setup();
    await act(() => inbox.getState().start());
    send();
    const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" });
    expect(select.value).toBe("p1");
    await waitFor(() =>
      expect([...select.options].map((o) => o.textContent)).toEqual([
        "my-project (active tab) — 2 waiting · 1 blocking",
        "kodare-site — 2 waiting · 1 blocking",
      ]),
    );
    expect(document.querySelector(".inbox__waiting--blocking")?.textContent).toBe(
      "2 waiting · 1 blocking",
    );
  });

  it("lists the waiting decisions first, blocking first, and opens the first one beside the list", async () => {
    const { inbox, send, pause } = setup();
    await act(() => inbox.getState().start());
    send();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows().map(titleOf)).toEqual([
      "DEC-000012 Storage format for exported reports",
      "DEC-000014 Name of the export menu entry",
      "DEC-000013 Wording of the empty-state message",
    ]);
    expect(rows()[0]!.className).toContain("decision-row--blocking");
    // Opened by itself: not the user stepping in.
    await waitFor(() => expect(rows()[0]!.getAttribute("aria-current")).toBe("true"));
    const detail = screen.getByRole("region", { name: "Selected decision" });
    await waitFor(() =>
      expect(detail.querySelector(".decision__title")?.textContent).toContain(
        "Storage format for exported reports",
      ),
    );
    expect(pause).not.toHaveBeenCalled();
    // The list and the decision can be selected and copied (T-INV-13, WB-37).
    expect(detail.closest(".selectable")).toHaveClass("inbox__body");
  });

  it("a click on a row shows it, marks it and stops its countdown (stepping in)", async () => {
    const { inbox, send, pause } = setup();
    await act(() => inbox.getState().start());
    send();
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.click(rows()[1]!);
    expect(pause).toHaveBeenCalledWith("p1", "DEC-000014");
    expect(rows()[1]!.getAttribute("aria-current")).toBe("true");
    expect(inbox.getState().selected).toEqual({ p1: "DEC-000014" });
    const detail = screen.getByRole("region", { name: "Selected decision" });
    await waitFor(() =>
      expect(detail.querySelector(".decision__title")?.textContent).toContain(
        "Name of the export menu entry",
      ),
    );
  });

  it("follows the active tab, and the switcher pins another project", async () => {
    const { inbox, send } = setup();
    await act(() => inbox.getState().start());
    send();
    const follow = screen.getByRole<HTMLInputElement>("checkbox", {
      name: "Follow the active tab",
    });
    expect(follow.checked).toBe(true);
    send({ active: "p2" });
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" }).value).toBe("p2");
    fireEvent.change(screen.getByRole("combobox", { name: "Project" }), {
      target: { value: "p1" },
    });
    expect(follow.checked).toBe(false);
    send({ active: "p2" });
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" }).value).toBe("p1");
    fireEvent.click(follow);
    expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Project" }).value).toBe("p2");
  });

  it("keyboard: arrows move in the list, Enter opens, Esc comes back to the same row", async () => {
    const { inbox, send } = setup();
    await act(() => inbox.getState().start());
    send();
    await waitFor(() => expect(rows()[0]!.getAttribute("aria-current")).toBe("true"));
    rows()[0]!.focus();
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows()[1]);
    fireEvent.keyDown(list(), { key: "End" });
    expect(document.activeElement).toBe(rows()[2]);
    fireEvent.keyDown(list(), { key: "Home" });
    fireEvent.keyDown(list(), { key: "ArrowDown" });
    // Enter on a button is its click.
    fireEvent.click(document.activeElement!);
    const detail = screen.getByRole("region", { name: "Selected decision" });
    await waitFor(() =>
      expect(detail.querySelector(".decision__title")?.textContent).toContain(
        "Name of the export menu entry",
      ),
    );
    const decision = within(detail).getByRole("region", { name: "Decision DEC-000014" });
    fireEvent.keyDown(decision, { key: "Escape" });
    expect(document.activeElement).toBe(rows()[1]);
  });

  it("a narrow window shows the list, then the decision with a way back (Esc too)", async () => {
    const { inbox, send } = setup(NARROW - 200);
    await act(() => inbox.getState().start());
    send();
    await waitFor(() => expect(rows()).toHaveLength(3));
    // Nothing opens by itself when only one pane fits.
    expect(screen.queryByRole("region", { name: "Selected decision" })).toBeNull();
    fireEvent.click(rows()[2]!);
    expect(screen.queryByRole("list", { name: "Decisions" })).toBeNull();
    const detail = screen.getByRole("region", { name: "Selected decision" });
    expect(within(detail).getByRole("button", { name: "← All decisions" })).toBeTruthy();
    const decision = await within(detail).findByRole("region", { name: "Decision DEC-000013" });
    fireEvent.keyDown(decision, { key: "Escape" });
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(document.activeElement).toBe(rows()[2]);
    fireEvent.click(rows()[0]!);
    fireEvent.click(screen.getByRole("button", { name: "← All decisions" }));
    expect(rows()).toHaveLength(3);
  });

  it("goes narrow and wide with the window", async () => {
    const { inbox, send } = setup();
    await act(() => inbox.getState().start());
    send();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(document.querySelector(".inbox__panes--narrow")).toBeNull();
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 500 });
    act(() => void window.dispatchEvent(new Event("resize")));
    expect(document.querySelector(".inbox__panes--narrow")).not.toBeNull();
  });

  it("Ctrl+W closes the window", async () => {
    const { inbox, send, services } = setup();
    await act(() => inbox.getState().start());
    send();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Project" }), {
      key: "w",
      ctrlKey: true,
    });
    await waitFor(() => expect(services.close).toHaveBeenCalledTimes(1));
    // Also with the focus on the page itself (after a dialog went, F-M7-02).
    fireEvent.keyDown(document.body, { key: "w", ctrlKey: true });
    await waitFor(() => expect(services.close).toHaveBeenCalledTimes(2));
  });

  it("closing with an unsent answer asks first: Keep editing keeps it, Discard and close drops it (T-M7-07)", async () => {
    const { inbox, send, services, answering } = setup();
    await act(() => inbox.getState().start());
    send();
    act(() => void answering.drafts.getState().start("p1", blocking, "answer"));
    send({ closeAsked: 1 });
    const dialog = await screen.findByRole("alertdialog", {
      name: "Close without saving your answer?",
    });
    expect(dialog.textContent).toContain("Answer to DEC-000012");
    // The common order (UX-21): the primary (red) first, the safe answer last and focused.
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Discard and close", "Keep editing"]);
    expect(document.activeElement?.textContent).toBe("Keep editing");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(Object.keys(answering.drafts.getState().drafts)).toHaveLength(1);
    expect(services.close).not.toHaveBeenCalled();
    send({ closeAsked: 2 });
    fireEvent.click(await screen.findByRole("button", { name: "Discard and close" }));
    await waitFor(() => expect(services.close).toHaveBeenCalledTimes(1));
    expect(services.drafts).toHaveBeenCalledWith([]);
    expect(answering.drafts.getState().drafts).toEqual({});
  });

  it("a file link in the decision opens in the main window's Documents (T-M7-07)", async () => {
    const { inbox, send, services } = setup();
    await act(() => inbox.getState().start());
    send();
    const link = await screen.findByRole("button", { name: "src/report/export.rs:12" });
    fireEvent.click(link);
    await waitFor(() =>
      expect(services.openFile).toHaveBeenCalledWith("p1", "src/report/export.rs", 12),
    );
  });

  it("sets Always on top and Open at start from the Window menu (WB-29)", async () => {
    const { inbox, send, services } = setup();
    await act(() => inbox.getState().start());
    send({ reopenAtStart: true });
    // Not in the header any more; "Follow the active tab" stays there.
    expect(screen.queryByRole("checkbox", { name: "Always on top" })).toBeNull();
    // The first decision has opened (and taken the focus) by itself.
    const detail = screen.getByRole("region", { name: "Selected decision" });
    await within(detail).findByRole("region", { name: "Decision DEC-000012" });
    await waitFor(() => expect(detail.contains(document.activeElement)).toBe(true));
    const button = screen.getByRole("button", { name: "Window ▾" });
    expect(button).toHaveAttribute("aria-haspopup", "menu");
    button.focus();
    fireEvent.click(button);
    let menu = screen.getByRole("menu", { name: "Window options" });
    const onTop = within(menu).getByRole("menuitemcheckbox", { name: "Always on top" });
    expect(onTop).toHaveAttribute("aria-checked", "false");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Open at start" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(onTop);
    await waitFor(() => expect(services.setOptions).toHaveBeenLastCalledWith(true, true));
    expect(screen.queryByRole("menu")).toBeNull();
    await waitFor(() => expect(button).toHaveFocus());
    fireEvent.click(button);
    menu = screen.getByRole("menu", { name: "Window options" });
    expect(within(menu).getByRole("menuitemcheckbox", { name: "Always on top" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Open at start" }));
    await waitFor(() => expect(services.setOptions).toHaveBeenLastCalledWith(true, false));
  });

  it("after a saved answer it moves on to the next waiting decision and says so (WB-25)", async () => {
    const { inbox, send, answer } = setup();
    await act(() => inbox.getState().start());
    send();
    const detail = screen.getByRole("region", { name: "Selected decision" });
    const decision = await within(detail).findByRole("region", { name: "Decision DEC-000012" });
    // Answer the blocking one (the fixture's required questions), review and save.
    fireEvent.click(within(decision).getByRole("radio", { name: "CSV" }));
    fireEvent.click(within(decision).getByRole("checkbox", { name: /Local disk/ }));
    const naming = within(decision).getByRole("region", {
      name: "How should exported files be named?",
    });
    fireEvent.change(within(naming).getByRole("textbox"), { target: { value: "r" } });
    fireEvent.click(within(decision).getByRole("button", { name: "Review answer…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Save your answer" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save answer" }));
    await waitFor(() => expect(inbox.getState().selected).toEqual({ p1: "DEC-000014" }));
    expect(answer).toHaveBeenCalledTimes(1);
    const notice = document.querySelector(".inbox__notice--info");
    expect(notice?.getAttribute("role")).toBe("status");
    expect(notice?.textContent).toBe(
      "Answer to DEC-000012 saved. Showing the next waiting decision, DEC-000014 (1 left).",
    );
    await within(detail).findByRole("region", { name: "Decision DEC-000014" });
  });

  it("shows auto mode's level in the header; a click opens the setting in the main window (WB-24)", async () => {
    const { inbox, send, services } = setup(1200, {
      p1: { kind: "ready", settings: { level: "normal", countdownSeconds: 10 } },
    });
    await act(() => inbox.getState().start());
    send();
    const chip = screen.getByRole("button", {
      name: "Auto: Normal · 10 s. Open the auto mode setting",
    });
    expect(chip).toHaveClass("decisions-auto--on");
    fireEvent.click(chip);
    await waitFor(() => expect(services.openSettings).toHaveBeenCalledWith("p1"));
  });

  it("reads pauses back when the window gets the focus", async () => {
    const { inbox, send, reload } = setup();
    await act(() => inbox.getState().start());
    send();
    reload.mockClear();
    act(() => void window.dispatchEvent(new Event("focus")));
    expect(reload).toHaveBeenCalledWith("p1");
  });

  it("with nothing waiting it says so in plain words", async () => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
    const { store: decisions } = storeWith([answered]);
    const services = {
      listen: vi.fn(async (cb: (s: InboxSnapshot) => void) =>
        cb({
          projects: [projects[0]!],
          active: "p1",
          request: null,
          alwaysOnTop: false,
          reopenAtStart: false,
          closeAsked: 0,
        }),
      ),
      setOptions: vi.fn(async () => undefined),
      close: vi.fn(async () => undefined),
      drafts: vi.fn(async () => undefined),
      openFile: vi.fn(async () => undefined),
    };
    const inbox = createInboxState(services);
    render(
      <InboxApp
        inbox={inbox}
        decisions={decisions}
        answering={{ drafts: createDecisionDrafts({ answer: vi.fn() }) }}
      />,
    );
    await act(() => inbox.getState().start());
    await waitFor(() => expect(screen.getByText("No open decisions in my-project")).toBeTruthy());
    expect(screen.getByText("nothing waiting")).toBeTruthy();
  });
});
