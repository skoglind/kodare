// T-M11-04 — the Jira widget (AC-M11-06).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, JiraSearch, JiraTransitions } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { jiraWidget, rowFacts } from "./JiraWidget";
import { clearSelection, mouseClick, selectText } from "../../test/selection";
import { transitionNotice, type TransitionServices } from "./useTransitions";
import { branchName, type IssueActionServices } from "./issueActions";
import { JiraFailed, missingText, notSetUpText, settingsFix } from "./setup";
import {
  clearSettingsSectionRequest,
  clearSettingsTabRequest,
  settingsTabRequest,
} from "../../ui/settings/fieldDrafts";

async function show(
  answers: (JiraSearch | Error)[],
  transitions?: TransitionServices,
  actions?: IssueActionServices,
) {
  const fetch = vi.fn(async () => {
    const a = answers.shift()!;
    if (a instanceof Error) throw a;
    return a;
  });
  const source = createSource<JiraSearch>({ fetch, interval: null });
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: { widgets: [{ id: "jira", visible: true }] },
    } as unknown as EffectiveSettings,
  });
  const openView = vi.fn();
  render(
    <WorkspacePanel
      projectId="p1"
      services={{
        widgets: [jiraWidget(source, transitions, actions)],
        settings,
        openFile: vi.fn(),
        openView,
      }}
      collapsed={[]}
      shown
      onCollapse={vi.fn()}
    />,
  );
  await act(async () => undefined);
  return { source, openView, section: screen.getByRole("region", { name: /Jira/ }) };
}

/** The T-INV-41 fields of an issue that reports none. */
const NONE = { issueType: "", priority: "", updated: "", url: "" };

const ISSUES: JiraSearch = {
  kind: "issues",
  truncated: true,
  issues: [
    {
      key: "ABC-1",
      summary: "<b>Fix</b> it",
      status: "In Progress",
      category: "indeterminate",
      ...NONE,
    },
    { key: "ABC-2", summary: "Plan", status: "To Do", category: "new", ...NONE },
  ],
};

describe("Jira widget", () => {
  it("lists key, summary and status with its category; the count; the cap; a click opens the issue", async () => {
    const { section, openView } = await show([ISSUES]);
    const rows = within(section).getAllByRole("listitem");
    // Two lines (T-INV-42, WA-28): the summary, then the key; the full summary in the tooltip.
    expect(rows[0]).toHaveTextContent("<b>Fix</b> it ABC-1");
    expect(rows[0]!.querySelector("b")).toBeNull();
    expect(rows[0]!.querySelector(".jira__summary")).toHaveTextContent("<b>Fix</b> it");
    expect(within(rows[0]!).getByRole("button", { name: /ABC-1/ })).toHaveAttribute(
      "title",
      "ABC-1: <b>Fix</b> it",
    );
    // Without transitions the status is plain text, not a button.
    expect(within(rows[0]!).getAllByRole("button")).toHaveLength(1);
    expect(rows[0]!.querySelector(".jira__status--indeterminate")).toHaveTextContent("In Progress");
    expect(screen.getByRole("button", { name: /^Jira/, expanded: true })).toHaveTextContent(
      "Jira2",
    );
    expect(within(section).getByRole("status")).toHaveTextContent("first 500");
    fireEvent.click(within(section).getByRole("button", { name: /ABC-2/ }));
    expect(openView).toHaveBeenCalledWith("p1", "jira:ABC-2");
  });

  it("a row's text can be selected: a drag-selection in it does not open it (T-INV-13, WA-35)", async () => {
    const { section, openView } = await show([ISSUES]);
    const row = within(section).getByRole("button", { name: /ABC-2/ });
    expect(row).toHaveAttribute("data-selectable-row");
    expect(row.closest(".selectable")).not.toBeNull();
    selectText(row);
    mouseClick(row);
    expect(openView).not.toHaveBeenCalled();
    clearSelection();
    mouseClick(row);
    expect(openView).toHaveBeenCalledWith("p1", "jira:ABC-2");
  });

  it("not configured says what is missing in the form's words (WA-29)", async () => {
    const t = await show([
      { kind: "notConfigured", missing: ["jira.url", "the API token"], refused: [] },
    ]);
    expect(t.section).toHaveTextContent(
      "Jira is not set up for this project: the site and the API token are missing. Set them in Settings › Jira.",
    );
    expect(t.section).not.toHaveTextContent("jira.url");
  });

  it("a refused site or e-mail is named as refused with the reader's reason, not as missing (F-M11-R-08)", async () => {
    const reason =
      "/home/u/.config/kodare/settings.json: jira.url must be an https:// address; using the default.";
    const t = await show([
      { kind: "notConfigured", missing: ["the API token"], refused: [{ key: "jira.url", reason }] },
    ]);
    expect(t.section).toHaveTextContent(
      `Jira is not set up for this project: the site was refused (${reason.slice(0, -1)}); the API token is missing. Correct it in Settings › Jira.`,
    );
    expect(t.section).not.toHaveTextContent("the site is missing");
    expect(within(t.section).getByRole("button", { name: "Open Jira settings" })).toBeVisible();
  });

  it("a site only the project's file names shows the unconfirmed state, not an error (J4)", async () => {
    const t = await show([{ kind: "unconfirmed", host: "evil.example" }]);
    expect(t.section).toHaveTextContent(
      "The Jira site evil.example comes from this project's file. Confirm it in Settings › Jira",
    );
    expect(t.section.querySelector(".widget__note--error")).toBeNull();
  });

  it("a failure after data keeps it, marked stale, with the reason", async () => {
    const t = await show([ISSUES, new Error("Jira did not accept the e-mail and API token (401)")]);
    await act(async () => t.source.trigger());
    // The data read before stays as it was (F-M11-Q-05: the stale check the name claims).
    const rows = within(t.section).getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("<b>Fix</b> it ABC-1");
    expect(rows[1]).toHaveTextContent("Plan ABC-2");
    // Marked stale: the stale note, with the reason and the age of what is shown.
    const stale = t.section.querySelector(".widget__note--stale");
    expect(stale).toHaveTextContent(/^Could not refresh: .*\(401\)\. Showing what was read /);
    expect(within(t.section).getByText(/Could not refresh/)).toBe(stale);
    // A plain error is not one the settings fix: no button.
    expect(within(t.section).queryByRole("button", { name: "Open Jira settings" })).toBeNull();
  });
});

// T-INV-38 (WA-29): the states the settings fix offer "Open Jira settings", which opens Settings at the Jira section.
describe("Open Jira settings", () => {
  const unauthorized = () =>
    new JiraFailed({ kind: "unauthorized" }, "Jira did not accept the e-mail and API token (401)");
  const pressOpen = (section: HTMLElement, keyboard: boolean) =>
    fireEvent.click(within(section).getByRole("button", { name: "Open Jira settings" }), {
      detail: keyboard ? 0 : 1,
    });
  const asked = () => {
    const at = settingsTabRequest.getState().section.p1;
    clearSettingsSectionRequest("p1");
    clearSettingsTabRequest("p1");
    return at;
  };

  it.each([
    ["not set up", { kind: "notConfigured", missing: ["jira.email"], refused: [] } as JiraSearch],
    ["a site to confirm", { kind: "unconfirmed", host: "evil.example" } as JiraSearch],
    [
      "a refused token",
      {
        kind: "failed",
        error: { kind: "unauthorized" },
        message: "Jira did not accept the e-mail and API token",
      } as JiraSearch,
    ],
  ])("%s", async (_what, answer) => {
    const t = await show([answer]);
    pressOpen(t.section, false);
    expect(t.openView).toHaveBeenCalledWith("p1", "settings");
    // A pointer click leaves the focus to the focus-return rule (T-UX-01).
    expect(asked()).toEqual({ tab: "project", id: "settings-widget-jira", focus: false });
  });

  it("a refused token before any data: under the error; from the keyboard the focus moves there", async () => {
    const t = await show([unauthorized()]);
    expect(within(t.section).getByRole("alert")).toHaveTextContent("401");
    pressOpen(t.section, true);
    expect(asked()).toEqual({ tab: "project", id: "settings-widget-jira", focus: true });
  });

  it("a refused token after data: under the stale note; gone after the next success", async () => {
    const t = await show([ISSUES, unauthorized(), ISSUES]);
    await act(async () => t.source.trigger());
    expect(within(t.section).getByText(/Could not refresh/)).toBeInTheDocument();
    expect(within(t.section).getByRole("button", { name: "Open Jira settings" })).toBeVisible();
    await act(async () => t.source.trigger());
    expect(within(t.section).queryByRole("button", { name: "Open Jira settings" })).toBeNull();
  });

  it("other failures (offline, a server error) have no button", async () => {
    const t = await show([new JiraFailed({ kind: "offline", reason: "dns" }, "Jira is offline")]);
    expect(within(t.section).getByRole("alert")).toHaveTextContent("offline");
    expect(within(t.section).queryByRole("button", { name: "Open Jira settings" })).toBeNull();
  });

  it("missingText() names the form's fields", () => {
    expect(missingText(["jira.url", "jira.email", "the API token"])).toBe(
      "the site, your e-mail and the API token",
    );
    expect(missingText(["the API token (keyring locked)"])).toBe("the API token (keyring locked)");
    expect(missingText([])).toBe("the connection");
  });

  it("notSetUpText() names refused settings with the reason, then what is missing (F-M11-R-08)", () => {
    const refused = (key: string, reason: string) => ({ key, reason });
    expect(notSetUpText({ missing: ["jira.email"], refused: [] })).toBe("your e-mail is missing");
    expect(notSetUpText({ missing: ["jira.url", "jira.email"], refused: [] })).toBe(
      "the site and your e-mail are missing",
    );
    expect(
      notSetUpText({
        missing: [],
        refused: [
          refused("jira.url", "f.json: jira.url must be an https:// address; using the default."),
          refused("jira.email", "f.json: jira.email must be an e-mail address; using the default."),
        ],
      }),
    ).toBe(
      "the site was refused (f.json: jira.url must be an https:// address; using the default); " +
        "your e-mail was refused (f.json: jira.email must be an e-mail address; using the default)",
    );
    expect(notSetUpText({ missing: [], refused: [] })).toBe("the connection is missing");
  });

  it("settingsFix(): a refused token, no permission or a rejected request", () => {
    expect(settingsFix({ kind: "unauthorized" })).toBe(true);
    expect(settingsFix({ kind: "forbidden" })).toBe(true);
    expect(settingsFix({ kind: "rejected", status: 400, message: "bad JQL" })).toBe(true);
    expect(settingsFix({ kind: "server", status: 502 })).toBe(false);
    expect(settingsFix({ kind: "rateLimited", seconds: 3 })).toBe(false);
  });
});

describe("status filter (D-094)", () => {
  it("shows all or one status, each with its count; to do before in progress before done", async () => {
    const { section } = await show([
      {
        kind: "issues",
        truncated: false,
        issues: [
          { key: "ABC-1", summary: "A", status: "In Progress", category: "indeterminate", ...NONE },
          { key: "ABC-2", summary: "B", status: "Done", category: "done", ...NONE },
          { key: "ABC-3", summary: "C", status: "To Do", category: "new", ...NONE },
          { key: "ABC-4", summary: "D", status: "In Progress", category: "indeterminate", ...NONE },
        ],
      },
    ]);
    const choices = within(section).getAllByRole("radio");
    expect(choices.map((c) => c.textContent)).toEqual([
      "All 4",
      "To Do 1",
      "In Progress 2",
      "Done 1",
    ]);
    expect(choices[0]).toHaveAttribute("aria-checked", "true");
    fireEvent.click(choices[2]!);
    expect(
      within(section)
        .getAllByRole("listitem")
        .map((r) => r.textContent),
    ).toEqual([expect.stringContaining("ABC-1"), expect.stringContaining("ABC-4")]);
    fireEvent.click(within(section).getByRole("radio", { name: /All/ }));
    expect(within(section).getAllByRole("listitem")).toHaveLength(4);
  });

  it("is one tab stop moved with the arrow keys, Home and End (T-INV-42, WA-30)", async () => {
    const { section } = await show([
      {
        kind: "issues",
        truncated: false,
        issues: [
          { key: "ABC-1", summary: "A", status: "In Progress", category: "indeterminate", ...NONE },
          { key: "ABC-3", summary: "C", status: "To Do", category: "new", ...NONE },
        ],
      },
    ]);
    const group = within(section).getByRole("radiogroup", { name: "Show" });
    const radios = () => within(group).getAllByRole("radio");
    expect(radios().map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    radios()[0]!.focus();
    fireEvent.keyDown(radios()[0]!, { key: "ArrowRight" });
    expect(radios()[1]).toHaveAttribute("aria-checked", "true");
    expect(radios()[1]).toHaveFocus();
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    expect(within(section).getAllByRole("listitem")).toHaveLength(1);
    fireEvent.keyDown(radios()[1]!, { key: "End" });
    expect(radios()[2]).toHaveAttribute("aria-checked", "true");
    // Past the end wraps round to All.
    fireEvent.keyDown(radios()[2]!, { key: "ArrowDown" });
    expect(radios()[0]).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(radios()[0]!, { key: "ArrowLeft" });
    expect(radios()[2]).toHaveAttribute("aria-checked", "true");
    fireEvent.keyDown(radios()[2]!, { key: "Home" });
    expect(radios()[0]).toHaveAttribute("aria-checked", "true");
    expect(radios()[0]).toHaveFocus();
  });
});

describe("the issue list from the keyboard (T-INV-46, WA-36)", () => {
  it("is one tab stop: Up / Down / Home / End between the rows, Right to the status button and back", async () => {
    const services: TransitionServices = {
      transitions: vi.fn(async (): Promise<JiraTransitions> => ({
        kind: "transitions",
        transitions: [],
      })),
      transition: vi.fn(),
      notify: vi.fn(),
      changed: vi.fn(),
    };
    const { section } = await show([ISSUES], services);
    const list = within(section).getByRole("list", { name: "Jira issues" });
    const opens = [...list.querySelectorAll<HTMLElement>(".jira__open")];
    const pills = within(list).getAllByRole("button", { name: /^Change status of/ });
    // One tab stop for the whole list: the first row's button; the status buttons are reached with the arrows.
    expect(opens.map((b) => b.tabIndex)).toEqual([0, -1]);
    expect(pills.map((b) => b.tabIndex)).toEqual([-1, -1]);
    opens[0]!.focus();
    fireEvent.keyDown(opens[0]!, { key: "ArrowDown" });
    expect(opens[1]).toHaveFocus();
    expect(opens.map((b) => b.tabIndex)).toEqual([-1, 0]);
    fireEvent.keyDown(opens[1]!, { key: "ArrowRight" });
    expect(pills[1]).toHaveFocus();
    fireEvent.keyDown(pills[1]!, { key: "ArrowLeft" });
    expect(opens[1]).toHaveFocus();
    fireEvent.keyDown(opens[1]!, { key: "Home" });
    expect(opens[0]).toHaveFocus();
    fireEvent.keyDown(opens[0]!, { key: "End" });
    expect(opens[1]).toHaveFocus();
    // From a status button Up goes to the row above's button; hovering moves nothing.
    pills[1]!.focus();
    fireEvent.mouseEnter(opens[0]!);
    expect(opens.map((b) => b.tabIndex)).toEqual([-1, 0]);
    fireEvent.keyDown(pills[1]!, { key: "ArrowUp" });
    expect(opens[0]).toHaveFocus();
  });
});

describe("status changes (T-M11-05, AC-M11-09)", () => {
  it("a right click lists the transitions; one needing fields is unavailable; choosing one moves the issue", async () => {
    const transition = vi.fn(async () => ({ kind: "done" }) as const);
    const changed = vi.fn();
    const notify = vi.fn();
    const services: TransitionServices = {
      transitions: async () => ({
        kind: "transitions",
        transitions: [
          {
            id: "21",
            name: "Start",
            to: "In Progress",
            toCategory: "indeterminate",
            requiredFields: [],
          },
          {
            id: "31",
            name: "Resolve",
            to: "Done",
            toCategory: "done",
            requiredFields: ["Resolution"],
          },
        ],
      }),
      transition,
      notify,
      changed,
    };
    const { section } = await show([ISSUES], services);
    await act(async () => {
      fireEvent.contextMenu(within(section).getAllByRole("listitem")[1]!, {
        clientX: 5,
        clientY: 5,
      });
    });
    // The menu names the issue (T-INV-42, WA-26): its label, and a first line with the key and summary.
    const menu = screen.getByRole("menu", { name: "Change status of ABC-2" });
    expect(menu.querySelector(".menu__heading")).toHaveTextContent("ABC-2: Plan");
    const resolve = within(menu).getByRole("menuitem", { name: /Resolve → Done/ });
    expect(resolve).toBeDisabled();
    expect(resolve).toHaveTextContent("requires fields: Resolution");
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: /Start → In Progress/ })),
    );
    expect(transition).toHaveBeenCalledWith("ABC-2", "21", "In Progress");
    expect(transition).toHaveBeenCalledTimes(1);
    expect(changed).toHaveBeenCalledWith("ABC-2");
    expect(notify).toHaveBeenCalledWith("ABC-2 moved to In Progress.", "info");
    // The moved row is marked for a moment.
    expect(within(section).getAllByRole("listitem")[1]).toHaveClass("jira__row--moved");
  });

  it("Jira's refusal is shown", async () => {
    const notify = vi.fn();
    const services: TransitionServices = {
      transitions: async () => ({
        kind: "transitions",
        transitions: [
          { id: "21", name: "Start", to: "In Progress", toCategory: "", requiredFields: [] },
        ],
      }),
      transition: async () => ({
        kind: "failed",
        error: { kind: "rejected", status: 400, message: "Not allowed" },
        message: "Jira refused the request (400): Not allowed",
      }),
      notify,
      changed: vi.fn(),
    };
    const { section } = await show([ISSUES], services);
    await act(async () => {
      fireEvent.contextMenu(within(section).getAllByRole("listitem")[0]!, {
        clientX: 5,
        clientY: 5,
      });
    });
    await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: /Start/ })));
    expect(notify).toHaveBeenCalledWith(
      "ABC-1 was not moved: Jira refused the request (400): Not allowed.",
      "error",
    );
  });

  it("the status pill is a button that opens the menu at once, filled when Jira answers (WA-28, WA-30)", async () => {
    let answer!: (r: JiraTransitions) => void;
    const transitions = vi.fn(
      () =>
        new Promise<JiraTransitions>((resolve) => {
          answer = resolve;
        }),
    );
    const services: TransitionServices = {
      transitions,
      transition: vi.fn(),
      notify: vi.fn(),
      changed: vi.fn(),
    };
    const { section } = await show([ISSUES], services);
    const pill = within(section).getByRole("button", {
      name: "Change status of ABC-1 (now In Progress)",
    });
    expect(pill).toHaveAttribute("aria-haspopup", "menu");
    expect(pill).toHaveClass("jira__status--indeterminate");
    await act(async () => fireEvent.click(pill));
    const menu = screen.getByRole("menu", { name: "Change status of ABC-1" });
    expect(menu).toHaveAttribute("aria-busy", "true");
    expect(within(menu).getByRole("menuitem", { name: "Loading…" })).toBeDisabled();
    await act(async () =>
      answer({
        kind: "transitions",
        transitions: [
          { id: "41", name: "Finish", to: "Done", toCategory: "done", requiredFields: [] },
        ],
      }),
    );
    expect(menu).not.toHaveAttribute("aria-busy");
    expect(within(menu).getByRole("menuitem", { name: /Finish → Done/ })).toHaveFocus();
    // Escape closes it and the focus goes back to the pill.
    await act(async () => {
      fireEvent.keyDown(menu, { key: "Escape" });
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(pill).toHaveFocus();
  });

  it("an answer for an earlier right click is ignored (WA-26)", async () => {
    const answers: ((r: JiraTransitions) => void)[] = [];
    const services: TransitionServices = {
      transitions: () =>
        new Promise<JiraTransitions>((resolve) => {
          answers.push(resolve);
        }),
      transition: vi.fn(),
      notify: vi.fn(),
      changed: vi.fn(),
    };
    const { section } = await show([ISSUES], services);
    const rows = within(section).getAllByRole("listitem");
    await act(async () => {
      fireEvent.contextMenu(rows[0]!, { clientX: 5, clientY: 5 });
    });
    await act(async () => {
      fireEvent.contextMenu(rows[1]!, { clientX: 5, clientY: 40 });
    });
    const move = (id: string, to: string): JiraTransitions => ({
      kind: "transitions",
      transitions: [{ id, name: "Move", to, toCategory: "", requiredFields: [] }],
    });
    // The second answers first; the first's late answer does not replace it.
    await act(async () => answers[1]!(move("2", "Second")));
    await act(async () => answers[0]!(move("1", "First")));
    const menu = screen.getByRole("menu", { name: "Change status of ABC-2" });
    expect(within(menu).getByRole("menuitem", { name: /Second/ })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitem", { name: /First/ })).toBeNull();
  });

  it.each<[JiraTransitions, string, string]>([
    [
      { kind: "movedAfterFailure", message: "Jira cannot be reached: no answer in time" },
      "ABC-1 moved to Done. The request failed (Jira cannot be reached: no answer in time), but Jira shows the new status; it was not sent again.",
      "info",
    ],
    [
      { kind: "notMoved", message: "Jira had a server error (504)", status: "In Progress" },
      "ABC-1 was not moved: the request failed (Jira had a server error (504)) and Jira still shows it as In Progress.",
      "warning",
    ],
    [
      { kind: "unknown", message: "Jira had a server error (502)" },
      "Result unknown for ABC-1: the request failed (Jira had a server error (502)) and the issue could not be read again. It is refreshed; check its status before trying again.",
      "warning",
    ],
  ])(
    "after an unclear failure the issue is read again: %o (WA-26)",
    async (result, text, level) => {
      const notify = vi.fn();
      const changed = vi.fn();
      const transition = vi.fn(async () => result);
      const services: TransitionServices = {
        transitions: async () => ({
          kind: "transitions",
          transitions: [
            { id: "41", name: "Finish", to: "Done", toCategory: "done", requiredFields: [] },
          ],
        }),
        transition,
        notify,
        changed,
      };
      const { section } = await show([ISSUES], services);
      await act(async () => {
        fireEvent.contextMenu(within(section).getAllByRole("listitem")[0]!, {
          clientX: 5,
          clientY: 5,
        });
      });
      await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: /Finish/ })));
      expect(notify).toHaveBeenCalledWith(text, level);
      // The list and the document are read again; the request is never sent twice.
      expect(changed).toHaveBeenCalledWith("ABC-1");
      expect(transition).toHaveBeenCalledTimes(1);
    },
  );

  it("a 401 or a rate limit says plainly that nothing moved, and nothing is read again", async () => {
    for (const [error, text] of [
      [
        { kind: "unauthorized" },
        "ABC-1 was not moved: Jira did not accept the e-mail and API token (401): check them in Settings › Jira.",
      ],
      [
        { kind: "rateLimited", seconds: 30 },
        "ABC-1 was not moved: Jira asks to wait 30 s (rate limit); try again after that.",
      ],
    ] as const) {
      expect(transitionNotice("ABC-1", "Done", { kind: "failed", error, message: "x" })).toEqual({
        text,
        level: "error",
        moved: false,
        reread: false,
      });
    }
  });

  it("a failure to read the transitions closes the menu with a notice", async () => {
    const notify = vi.fn();
    const services: TransitionServices = {
      transitions: async () => ({
        kind: "failed",
        error: { kind: "unauthorized" },
        message: "Jira did not accept the e-mail and API token (401)",
      }),
      transition: vi.fn(),
      notify,
      changed: vi.fn(),
    };
    const { section } = await show([ISSUES], services);
    await act(async () => {
      fireEvent.contextMenu(within(section).getAllByRole("listitem")[0]!, {
        clientX: 5,
        clientY: 5,
      });
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(notify).toHaveBeenCalledWith(
      "Could not read the status changes of ABC-1: Jira did not accept the e-mail and API token (401): check them in Settings › Jira.",
      "error",
    );
  });
});

describe("Jira rows: facts and actions (T-INV-41)", () => {
  const ROW: JiraSearch = {
    kind: "issues",
    truncated: false,
    issues: [
      {
        key: "ABC-1",
        summary: "Åtgärda inloggningen",
        status: "To Do",
        category: "new",
        issueType: "Bug",
        priority: "High‮",
        updated: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        url: "https://acme.atlassian.net/browse/ABC-1",
      },
    ],
  };

  it("the key line names the type, the priority and the updated age", async () => {
    const { section } = await show([ROW]);
    const row = within(section).getAllByRole("listitem")[0]!;
    expect(row.querySelector(".jira__line")).toHaveTextContent(
      "ABC-1 · Bug · High� · updated 3 h ago",
    );
    expect(rowFacts({ ...ROW.issues[0]!, issueType: "", priority: "", updated: "x" }, 0)).toEqual(
      [],
    );
  });

  it("a right click offers open and copy actions above the status changes; each copies once", async () => {
    const copy = vi.fn(async () => undefined);
    const openUrl = vi.fn(async () => undefined);
    const notify = vi.fn();
    const transitions: TransitionServices = {
      transitions: async () => ({
        kind: "transitions",
        transitions: [
          { id: "21", name: "Start", to: "In Progress", toCategory: "", requiredFields: [] },
        ],
      }),
      transition: vi.fn(),
      notify,
      changed: vi.fn(),
    };
    const { section } = await show([ROW], transitions, { copy, openUrl, notify });
    const open = () =>
      act(async () => {
        fireEvent.contextMenu(within(section).getAllByRole("listitem")[0]!, {
          clientX: 5,
          clientY: 5,
        });
      });
    await open();
    const menu = screen.getByRole("menu", { name: "Actions for ABC-1" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual([
      "Open in browser",
      "Copy key",
      "Copy link",
      "Copy branch name",
      "Change status: Start → In Progress",
    ]);
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Copy branch name" })),
    );
    expect(copy).toHaveBeenCalledWith("ABC-1-atgarda-inloggningen");
    expect(notify).toHaveBeenCalledWith(
      "Copied the branch name ABC-1-atgarda-inloggningen.",
      "info",
    );
    await open();
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Open in browser" })),
    );
    expect(openUrl).toHaveBeenCalledWith("https://acme.atlassian.net/browse/ABC-1");
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("without transitions the row menu has the actions only", async () => {
    const copy = vi.fn(async () => undefined);
    const { section } = await show([ROW], undefined, { copy, notify: vi.fn() });
    await act(async () => {
      fireEvent.contextMenu(within(section).getAllByRole("listitem")[0]!, {
        clientX: 5,
        clientY: 5,
      });
    });
    const menu = screen.getByRole("menu", { name: "Actions for ABC-1" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Copy key", "Copy link", "Copy branch name"]);
  });

  it("branchName(): kebab case, accents dropped, cut at a word end, the key alone when nothing is left", () => {
    expect(branchName("ABC-123", "Fix the *login* page!")).toBe("ABC-123-fix-the-login-page");
    expect(branchName("ABC-1", "Åtgärda Ölet")).toBe("ABC-1-atgarda-olet");
    expect(branchName("ABC-1", "日本語")).toBe("ABC-1");
    const long = branchName("ABC-1", "word ".repeat(40));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long).toMatch(/^ABC-1-(word-)*word$/);
    expect(branchName("ABC-1", "x".repeat(100))).toHaveLength(60);
  });
});
