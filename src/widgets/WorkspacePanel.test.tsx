// T-M9-02 — the Workspace panel and its widget frames (AC-M9-05, -06, -07).
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, WidgetId, WidgetSetting } from "../ipc/types";
import { createGlobalSettingsStore } from "../state/settingsStore";
import { createProjectSettingsStore, setProjectSettings } from "../state/projectSettingsStore";
import { createSource, type Source } from "../state/sources";
import { deferred } from "../test/fixtures";
import { ageText } from "./WidgetFrame";
import { defineWidget, type WidgetDefinition } from "./registry";
import { WorkspacePanel } from "./WorkspacePanel";
import {
  clearSettingsSectionRequest,
  clearSettingsTabRequest,
  settingsTabRequest,
} from "../ui/settings/fieldDrafts";

/** A widget over a list of strings, with a fetch the test controls. */
function listWidget(id: WidgetId, title: string, Body?: WidgetDefinition<string[]>["Body"]) {
  let answer = deferred<string[]>();
  const fetch = vi.fn(() => answer.promise);
  const source = createSource<string[]>({ fetch, interval: null });
  const definition = defineWidget<string[]>({
    id,
    title,
    source: () => source,
    count: (d) => d.length,
    isEmpty: (d) => d.length === 0,
    emptyText: `No ${title.toLowerCase()}.`,
    Body:
      Body ??
      (({ data }) => (
        <ul>
          {data.map((d) => (
            <li key={d}>{d}</li>
          ))}
        </ul>
      )),
  });
  return {
    definition,
    fetch,
    source: source as Source<string[]>,
    answer: async (v: string[] | Error) => {
      await act(async () => {
        if (v instanceof Error) answer.reject(v);
        else answer.resolve(v);
      });
      answer = deferred<string[]>();
    },
  };
}

function settingsWith(widgets: WidgetSetting[]) {
  const store = createGlobalSettingsStore();
  store.setState({
    settings: { workspace: { widgets } } as unknown as EffectiveSettings,
    version: null,
  });
  return store;
}

const titles = () =>
  screen
    .queryAllByRole("button", { expanded: true })
    .concat(screen.queryAllByRole("button", { expanded: false }));

describe("WorkspacePanel", () => {
  it("shows the visible widgets in the configured order and follows a settings change live (AC-M9-05)", async () => {
    const git = listWidget("git", "Git");
    const jira = listWidget("jira", "Jira");
    const settings = settingsWith([
      { id: "git", visible: true },
      { id: "jira", visible: true },
    ]);
    render(
      <WorkspacePanel
        projectId="p1"
        services={{ widgets: [jira.definition, git.definition], settings, openFile: vi.fn() }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    const order = () => screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    expect(order()).toEqual(["widget-p1-git-title", "widget-p1-jira-title"]);
    act(() =>
      settings.setState({
        settings: {
          workspace: {
            widgets: [
              { id: "jira", visible: true },
              { id: "git", visible: false },
            ],
          },
        } as unknown as EffectiveSettings,
      }),
    );
    expect(order()).toEqual(["widget-p1-jira-title"]);
    expect(titles()).toHaveLength(1);
  });

  it("a project's own widget list wins; another project keeps the global one (D-109)", () => {
    const git = listWidget("git", "Git");
    const agents = listWidget("agents", "Agents");
    const settings = settingsWith([
      { id: "git", visible: true },
      { id: "agents", visible: true },
    ]);
    const projectSettings = createProjectSettingsStore();
    setProjectSettings(projectSettings, "p1", {
      github: { notifications: true, showOwner: true },
      settings: {
        workspace: {
          widgets: [
            { id: "agents", visible: true },
            { id: "git", visible: false },
          ],
        },
      } as unknown as EffectiveSettings,
      version: "v",
    });
    const services = {
      widgets: [git.definition, agents.definition],
      settings,
      projectSettings,
      openFile: vi.fn(),
    };
    const panel = (projectId: string) => (
      <WorkspacePanel
        projectId={projectId}
        services={services}
        collapsed={[]}
        shown={false}
        onCollapse={vi.fn()}
      />
    );
    const order = () => screen.getAllByRole("region").map((r) => r.getAttribute("aria-labelledby"));
    const view = render(panel("p1"));
    expect(order()).toEqual(["widget-p1-agents-title"]);
    view.rerender(panel("p2"));
    expect(order()).toEqual(["widget-p2-git-title", "widget-p2-agents-title"]);
  });

  it("loading, data with its count, empty, stale with its age, error (AC-M9-07)", async () => {
    const git = listWidget("git", "Git");
    const settings = settingsWith([{ id: "git", visible: true }]);
    render(
      <WorkspacePanel
        projectId="p1"
        services={{ widgets: [git.definition], settings, openFile: vi.fn() }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    const section = screen.getByRole("region", { name: /Git/ });
    expect(within(section).getByRole("status")).toHaveTextContent("Loading…");
    await git.answer(["a.ts", "b.ts"]);
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("button", { name: /Git/, expanded: true })).toHaveTextContent("Git2");
    fireEvent.click(screen.getByRole("button", { name: "Refresh Git" }));
    // Refreshing existing data keeps it on screen (no layout shift), and the refresh control says so (F-M9-R-03).
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "Refresh Git" })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    await git.answer(new Error("index.lock exists"));
    expect(within(section).getByRole("status")).toHaveTextContent(
      "Could not refresh: index.lock exists. Showing what was read just now.",
    );
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Refresh Git" }));
    await git.answer([]);
    expect(within(section).getByText("No git.")).toBeInTheDocument();
    expect(ageText(3 * 60_000)).toBe("3 min ago");
    expect(ageText(2 * 3_600_000)).toBe("2 h ago");
    expect(ageText(26 * 3_600_000)).toBe("1 day ago");
  });

  it("a collapsed widget: slow background reads, the count's age, dimmed when overdue; Refresh reads once (T-INV-45)", async () => {
    vi.useFakeTimers();
    try {
      // GitHub-like: polled slowly while collapsed (DEC-000014 collapsed_poll).
      const inbox = vi.fn<() => Promise<string[]>>().mockResolvedValue(["pr"]);
      const github = createSource<string[]>({
        fetch: inbox,
        interval: 60_000,
        backgroundInterval: 600_000,
      });
      // Git-like: no background interval, so collapsed it rests.
      const status = vi.fn<() => Promise<string[]>>().mockResolvedValue(["a.ts", "b.ts"]);
      const git = createSource<string[]>({ fetch: status, interval: 30_000 });
      const widget = (id: WidgetId, title: string, source: Source<string[]>) =>
        defineWidget<string[]>({
          id,
          title,
          source: () => source,
          count: (d) => d.length,
          emptyText: "",
          Body: () => null,
        });
      const view = render(
        <WorkspacePanel
          projectId="p1"
          services={{
            widgets: [widget("github", "GitHub", github), widget("git", "Git", git)],
            settings: settingsWith([
              { id: "github", visible: true },
              { id: "git", visible: true },
            ]),
            openFile: vi.fn(),
          }}
          collapsed={["github", "git"]}
          shown
          onCollapse={vi.fn()}
        />,
      );
      await act(async () => vi.advanceTimersByTimeAsync(0));
      const gh = screen.getByRole("region", { name: /GitHub/ });
      expect(inbox).toHaveBeenCalledTimes(1);
      expect(status).not.toHaveBeenCalled();
      expect(gh.querySelector(".widget__count")).toHaveTextContent("1");
      expect(gh.querySelector(".widget__age")).toBeNull(); // under a minute: no age
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(gh.querySelector(".widget__age")).toHaveTextContent("5 min ago");
      expect(gh.querySelector(".widget__count")).not.toHaveClass("widget__count--old");
      expect(inbox).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(inbox).toHaveBeenCalledTimes(2); // the slow interval
      expect(gh.querySelector(".widget__age")).toBeNull();
      // A failed background read: the count stays, dimmed, and says why.
      inbox.mockRejectedValueOnce(new Error("offline"));
      await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
      expect(inbox).toHaveBeenCalledTimes(3);
      expect(gh.querySelector(".widget__count")).toHaveClass("widget__count--old");
      expect(gh.querySelector(".widget__age")).toHaveAttribute(
        "title",
        "Updated 10 min ago; the last refresh failed: offline",
      );
      // Git collapsed: Refresh reads once, then it rests again; its count gets old.
      const gitSection = document.getElementById("widget-p1-git-title")!.closest("section")!;
      fireEvent.click(screen.getByRole("button", { name: "Refresh Git" }));
      await act(async () => vi.advanceTimersByTimeAsync(0));
      expect(status).toHaveBeenCalledTimes(1);
      expect(gitSection.querySelector(".widget__count")).toHaveTextContent("2");
      await act(async () => vi.advanceTimersByTimeAsync(5 * 60_000));
      expect(status).toHaveBeenCalledTimes(1);
      expect(gitSection.querySelector(".widget__count")).toHaveClass("widget__count--old");
      expect(gitSection.querySelector(".widget__age")).toHaveTextContent("5 min ago");
      // The refresh tooltip says when the data was read.
      const refresh = screen.getByRole("button", { name: "Refresh Git" });
      fireEvent.pointerEnter(refresh);
      expect(refresh).toHaveAttribute("title", "Refresh (updated 5 min ago)");
      // Hidden (another tab, another project): no background reads.
      view.unmount();
      await act(async () => vi.advanceTimersByTimeAsync(60 * 60_000));
      expect(inbox).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("the header menu: Settings for this widget, Move up / down, Remove, and when the data was read (T-INV-52, TASK-000109)", async () => {
    const git = listWidget("git", "Git");
    const jira = listWidget("jira", "Jira");
    const list: WidgetSetting[] = [
      { id: "git", visible: true },
      { id: "agents", visible: false },
      { id: "jira", visible: true },
    ];
    const writeWidgets = vi.fn(async () => undefined);
    const openView = vi.fn();
    render(
      <WorkspacePanel
        projectId="p1"
        services={{
          widgets: [git.definition, jira.definition],
          settings: settingsWith(list),
          openFile: vi.fn(),
          openView,
          writeWidgets,
        }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    await git.answer(["a.ts"]);
    // From the keyboard (detail 0): the focus comes back to the button when the menu closes.
    const button = screen.getByRole("button", { name: "Git options" });
    button.focus();
    fireEvent.click(button, { detail: 0 });
    let menu = screen.getByRole("menu", { name: "Git options" });
    expect(menu).toHaveTextContent("Git · updated just now");
    // Git has no settings of its own: no "Settings for this widget" (TASK-000109).
    expect(within(menu).queryByRole("menuitem", { name: "Settings for this widget" })).toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Move up" })).toBeDisabled();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Move down" }));
    expect(writeWidgets).toHaveBeenLastCalledWith("p1", [
      { id: "jira", visible: true },
      { id: "agents", visible: false },
      { id: "git", visible: true },
    ]);
    expect(button).toHaveFocus();
    fireEvent.click(screen.getByRole("button", { name: "Jira options" }));
    menu = screen.getByRole("menu", { name: "Jira options" });
    expect(menu).toHaveTextContent(/^Jira/); // not read yet: no age
    expect(within(menu).getByRole("menuitem", { name: "Move down" })).toBeDisabled();
    expect(within(menu).queryByRole("menuitem", { name: "Hide" })).toBeNull();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove from Workspace" }));
    expect(writeWidgets).toHaveBeenLastCalledWith("p1", [
      { id: "git", visible: true },
      { id: "agents", visible: false },
      { id: "jira", visible: false },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Jira options" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings for this widget" }));
    expect(openView).toHaveBeenCalledWith("p1", "settings");
    expect(settingsTabRequest.getState().section.p1).toMatchObject({
      tab: "project",
      id: "settings-widget-jira",
    });
    clearSettingsSectionRequest("p1");
    clearSettingsTabRequest("p1");
  });

  it("a source with no data and a failure shows the error", async () => {
    const jira = listWidget("jira", "Jira");
    render(
      <WorkspacePanel
        projectId="p1"
        services={{
          widgets: [jira.definition],
          settings: settingsWith([{ id: "jira", visible: true }]),
          openFile: vi.fn(),
        }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    await jira.answer(new Error("Jira is not configured"));
    expect(screen.getByRole("alert")).toHaveTextContent("Jira is not configured");
  });

  it("a project without a session: the title and Loading…, no source runs (F-M9-A-03)", () => {
    const git = defineWidget<string[]>({
      id: "git",
      title: "Git",
      source: () => null,
      emptyText: "",
      Body: () => <p>never</p>,
    });
    const { container } = render(
      <WorkspacePanel
        projectId="p1"
        services={{
          widgets: [git],
          settings: settingsWith([{ id: "git", visible: true }]),
          openFile: vi.fn(),
        }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    const section = container.querySelector("section.widget")!;
    expect(section).toHaveAccessibleName("Git");
    expect(within(section as HTMLElement).getByRole("status")).toHaveTextContent("Loading…");
    expect(screen.queryByText("never")).toBeNull();
  });

  it("a widget that throws shows its error with Retry; the others keep working (AC-M9-06)", async () => {
    let broken = true;
    const bad = listWidget("jira", "Jira", ({ data }) => {
      if (broken) throw new Error("boom");
      return <p>{data.join(",")} fine</p>;
    });
    const good = listWidget("git", "Git");
    const settings = settingsWith([
      { id: "jira", visible: true },
      { id: "git", visible: true },
    ]);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => undefined);
    render(
      <WorkspacePanel
        projectId="p1"
        services={{ widgets: [bad.definition, good.definition], settings, openFile: vi.fn() }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    await bad.answer(["x"]);
    await good.answer(["ok.ts"]);
    const jira = screen.getByRole("region", { name: /Jira/ });
    expect(within(jira).getByRole("alert")).toHaveTextContent("Jira stopped working: boom");
    expect(
      within(screen.getByRole("region", { name: /Git/ })).getByRole("listitem"),
    ).toHaveTextContent("ok.ts");
    broken = false;
    fireEvent.click(within(jira).getByRole("button", { name: "Retry" }));
    expect(within(jira).getByText("x fine")).toBeInTheDocument();
    quiet.mockRestore();
  });

  it("a collapsed widget or a hidden panel does not run its source; expanding it does", async () => {
    const git = listWidget("git", "Git");
    const onCollapse = vi.fn();
    const settings = settingsWith([{ id: "git", visible: true }]);
    const view = (collapsed: string[], shown: boolean) => (
      <WorkspacePanel
        projectId="p1"
        services={{ widgets: [git.definition], settings, openFile: vi.fn() }}
        collapsed={collapsed}
        shown={shown}
        onCollapse={onCollapse}
      />
    );
    const { rerender } = render(view(["git"], true));
    expect(git.fetch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Git/, expanded: false }));
    expect(onCollapse).toHaveBeenCalledWith("git", false);
    rerender(view([], false));
    expect(git.fetch).not.toHaveBeenCalled();
    rerender(view([], true));
    expect(git.fetch).toHaveBeenCalledTimes(1);
  });

  it("+ Add widget lists the Workspace's widgets not shown, each with what it shows, and adds one last (TASK-000109)", () => {
    const git = listWidget("git", "Git");
    const agents = listWidget("agents", "Agents");
    const claude = listWidget("claude", "Claude");
    const activity = listWidget("activity", "Activity");
    const list: WidgetSetting[] = [
      { id: "agents", visible: false },
      { id: "git", visible: true },
      { id: "activity", visible: false },
    ];
    const writeWidgets = vi.fn(async () => undefined);
    render(
      <WorkspacePanel
        projectId="p1"
        services={{
          widgets: [git.definition, agents.definition, claude.definition, activity.definition],
          settings: settingsWith(list),
          openFile: vi.fn(),
          writeWidgets,
        }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
        exclude={["activity"]}
      />,
    );
    const add = screen.getByRole("button", { name: "+ Add widget" });
    add.focus();
    fireEvent.click(add, { detail: 0 });
    const menu = screen.getByRole("menu", { name: "Add widget" });
    // Agents (hidden) and Claude (not in the list) — not Git (shown), not Activity (a tab of its own).
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual([
      "AgentsClaude Code sessions and their agents",
      "ClaudeClaude Code's state, model and context",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^Agents/ }));
    expect(writeWidgets).toHaveBeenLastCalledWith("p1", [
      { id: "git", visible: true },
      { id: "activity", visible: false },
      { id: "agents", visible: true },
    ]);
    expect(add).toHaveFocus();
  });

  it("with every widget shown there is no + Add widget; with none, the empty Workspace offers it (T-INV-38, WB-34)", () => {
    const git = listWidget("git", "Git");
    const writeWidgets = vi.fn(async () => undefined);
    const { rerender } = render(
      <WorkspacePanel
        projectId="p1"
        services={{
          widgets: [git.definition],
          settings: settingsWith([{ id: "git", visible: true }]),
          openFile: vi.fn(),
          writeWidgets,
        }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "+ Add widget" })).toBeNull();
    rerender(
      <WorkspacePanel
        projectId="p1"
        services={{
          widgets: [git.definition],
          settings: settingsWith([{ id: "git", visible: false }]),
          openFile: vi.fn(),
          writeWidgets,
        }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    expect(screen.getByText("No widgets in the Workspace.")).not.toHaveTextContent(
      "workspace.widgets",
    );
    fireEvent.click(screen.getByRole("button", { name: "+ Add widget" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /^Git/ }));
    expect(writeWidgets).toHaveBeenLastCalledWith("p1", [{ id: "git", visible: true }]);
  });
});
