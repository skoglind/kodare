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
      "Could not refresh (index.lock exists); showing data from just now.",
    );
    expect(within(section).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Refresh Git" }));
    await git.answer([]);
    expect(within(section).getByText("No git.")).toBeInTheDocument();
    expect(ageText(3 * 60_000)).toBe("3 min ago");
    expect(ageText(2 * 3_600_000)).toBe("2 h ago");
    expect(ageText(26 * 3_600_000)).toBe("1 day ago");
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

  it("says so when no widget is shown", () => {
    render(
      <WorkspacePanel
        projectId="p1"
        services={{ widgets: [], settings: settingsWith([]), openFile: vi.fn() }}
        collapsed={[]}
        shown
        onCollapse={vi.fn()}
      />,
    );
    expect(screen.getByText(/No widgets to show/)).toBeInTheDocument();
  });
});
