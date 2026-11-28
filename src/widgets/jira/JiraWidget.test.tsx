// T-M11-04 — the Jira widget (AC-M11-06).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, JiraSearch } from "../../ipc/types";
import { createGlobalSettingsStore } from "../../state/settingsStore";
import { createSource } from "../../state/sources";
import { WorkspacePanel } from "../WorkspacePanel";
import { jiraWidget } from "./JiraWidget";
import type { TransitionServices } from "./useTransitions";

async function show(answers: (JiraSearch | Error)[], transitions?: TransitionServices) {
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
        widgets: [jiraWidget(source, transitions)],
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

const ISSUES: JiraSearch = {
  kind: "issues",
  truncated: true,
  issues: [
    { key: "ABC-1", summary: "<b>Fix</b> it", status: "In Progress", category: "indeterminate" },
    { key: "ABC-2", summary: "Plan", status: "To Do", category: "new" },
  ],
};

describe("Jira widget", () => {
  it("lists key, summary and status with its category; the count; the cap; a click opens the issue", async () => {
    const { section, openView } = await show([ISSUES]);
    const rows = within(section).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("ABC-1 <b>Fix</b> it");
    expect(rows[0]!.querySelector("b")).toBeNull();
    expect(rows[0]!.querySelector(".jira__status--indeterminate")).toHaveTextContent("In Progress");
    expect(screen.getByRole("button", { name: /^Jira/, expanded: true })).toHaveTextContent(
      "Jira2",
    );
    expect(within(section).getByRole("status")).toHaveTextContent("first 500");
    fireEvent.click(within(section).getByRole("button", { name: /ABC-2/ }));
    expect(openView).toHaveBeenCalledWith("p1", "jira:ABC-2");
  });

  it("not configured says what is missing; a failure after data keeps it, marked stale", async () => {
    const t = await show([{ kind: "notConfigured", missing: ["jira.url", "the API token"] }]);
    expect(t.section).toHaveTextContent("Not configured: jira.url, the API token.");
  });

  it("a site only the project's file names shows the unconfirmed state, not an error (J4)", async () => {
    const t = await show([{ kind: "unconfirmed", host: "evil.example" }]);
    expect(t.section).toHaveTextContent(
      "The Jira site evil.example comes from this project's file. Confirm it in the Settings tab",
    );
    expect(t.section.querySelector(".widget__note--error")).toBeNull();
  });

  it("a failure after data keeps it (stale) with the reason", async () => {
    const t = await show([ISSUES, new Error("Jira did not accept the e-mail and API token (401)")]);
    await act(async () => t.source.trigger());
    expect(within(t.section).getAllByRole("listitem")).toHaveLength(2);
    expect(within(t.section).getByText(/Could not refresh/)).toHaveTextContent("401");
  });
});

describe("status filter (D-094)", () => {
  it("shows all or one status, each with its count; to do before in progress before done", async () => {
    const { section } = await show([
      {
        kind: "issues",
        truncated: false,
        issues: [
          { key: "ABC-1", summary: "A", status: "In Progress", category: "indeterminate" },
          { key: "ABC-2", summary: "B", status: "Done", category: "done" },
          { key: "ABC-3", summary: "C", status: "To Do", category: "new" },
          { key: "ABC-4", summary: "D", status: "In Progress", category: "indeterminate" },
        ],
      },
    ]);
    const choices = within(section).getAllByRole("radio");
    expect(choices.map((c) => c.textContent)).toEqual(["All4", "To Do1", "In Progress2", "Done1"]);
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
    const menu = screen.getByRole("menu", { name: "Change status" });
    const resolve = within(menu).getByRole("menuitem", { name: /Resolve → Done/ });
    expect(resolve).toBeDisabled();
    expect(resolve).toHaveTextContent("requires fields: Resolution");
    await act(async () =>
      fireEvent.click(within(menu).getByRole("menuitem", { name: /Start → In Progress/ })),
    );
    expect(transition).toHaveBeenCalledWith("ABC-2", "21", "In Progress");
    expect(changed).toHaveBeenCalledWith("ABC-2");
    expect(notify).toHaveBeenCalledWith("ABC-2 moved to In Progress.");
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
    expect(notify).toHaveBeenCalledWith("Jira: Jira refused the request (400): Not allowed");
  });
});
