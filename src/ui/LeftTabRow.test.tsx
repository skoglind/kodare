import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fittingTabs, LeftTabRow, type TabChoice } from "./LeftTabRow";
import type { LeftTab } from "../state/projects";

const TABS: (readonly [LeftTab, string])[] = [
  ["files", "Files"],
  ["workspace", "Workspace"],
  ["tasks", "Tasks"],
  ["decisions", "Decisions"],
  ["jira", "Jira"],
];

describe("fittingTabs (TASK-000109)", () => {
  const ids = TABS.map(([t]) => t);
  const widths = new Map<LeftTab, number>(ids.map((t) => [t, 48]));

  it("keeps the first tabs that fit, in order", () => {
    // 50 px each with the gap: three fit in 150.
    expect([...fittingTabs(ids, widths, 150, "files")]).toEqual(["files", "workspace", "tasks"]);
    expect([...fittingTabs(ids, widths, 1000, "files")]).toEqual(ids);
  });

  it("always keeps the selected tab, leaving out optional tabs (never Files or Workspace) to make room", () => {
    // Room for three: Files, Workspace and the selected one; Tasks gives way.
    expect([...fittingTabs(ids, widths, 150, "jira")].sort()).toEqual(
      ["files", "workspace", "jira"].sort(),
    );
    // The selected tab after the three that fit at the default width (the E2E case): Tasks gives way, not Workspace.
    expect([...fittingTabs(ids, widths, 160, "decisions")].sort()).toEqual(
      ["files", "workspace", "decisions"].sort(),
    );
    // Even with too little room the pinned ones are not dropped for it.
    expect([...fittingTabs(ids, widths, 60, "jira")].sort()).toEqual(["files", "jira"].sort());
  });
});

describe("LeftTabRow (TASK-000109, DEC-000051)", () => {
  const choices: TabChoice[] = [
    {
      id: "tasksTab",
      label: "Tasks",
      shown: true,
      waiting: "Shown once the AI workspace has tasks/",
    },
    { id: "decisionsTab", label: "Decisions", shown: true, waiting: null },
    { id: "jira", label: "Jira", shown: false, waiting: null },
  ];

  function show(onChoose = vi.fn(), onSelect = vi.fn()) {
    render(
      <LeftTabRow
        projectId="p1"
        tabs={TABS.slice(0, 4)}
        selected="workspace"
        onSelect={onSelect}
        badge={() => null}
        choices={choices}
        onChoose={onChoose}
        active
      />,
    );
    return { onChoose, onSelect };
  }

  it("the ⌄ menu turns the optional tabs on and off and says why one that is on does not show", () => {
    const { onChoose } = show();
    const more = screen.getByRole("button", { name: "Tabs" });
    more.focus();
    fireEvent.click(more, { detail: 0 });
    const menu = screen.getByRole("menu", { name: "Tabs" });
    const items = within(menu).getAllByRole("menuitemcheckbox");
    expect(items.map((i) => [i.textContent, i.getAttribute("aria-checked")])).toEqual([
      ["✓TasksShown once the AI workspace has tasks/", "true"],
      ["✓Decisions", "true"],
      ["Jira", "false"],
    ]);
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "Jira" }));
    expect(onChoose).toHaveBeenLastCalledWith("jira", true);
    // From the keyboard the focus comes back to ⌄.
    expect(more).toHaveFocus();
    fireEvent.click(more);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Decisions" }));
    expect(onChoose).toHaveBeenLastCalledWith("decisionsTab", false);
  });

  it("the arrow keys move between the tabs in the row and select them", () => {
    const { onSelect } = show();
    const workspace = screen.getByRole("tab", { name: "Workspace" });
    expect(workspace).toHaveAttribute("tabindex", "0");
    act(() => workspace.focus());
    fireEvent.keyDown(workspace, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenLastCalledWith("tasks");
    fireEvent.keyDown(workspace, { key: "ArrowLeft" });
    expect(onSelect).toHaveBeenLastCalledWith("files");
  });

  it("without choices and with every tab in the row there is no ⌄", () => {
    render(
      <LeftTabRow
        projectId="p1"
        tabs={TABS.slice(0, 2)}
        selected="files"
        onSelect={vi.fn()}
        badge={() => null}
        choices={[]}
        active
      />,
    );
    expect(screen.queryByRole("button", { name: /^Tabs/ })).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(2);
  });
});
