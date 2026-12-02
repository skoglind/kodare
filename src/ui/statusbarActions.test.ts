// T-INV-51 (D-196; WA-14, WB-30): what the statusbar's fields open.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, WidgetId } from "../ipc/types";
import { createProjectStore } from "../state/projectStore";
import { createGlobalSettingsStore } from "../state/settingsStore";
import { createSource } from "../state/sources";
import { FakeBackend } from "../test/fixtures";
import { defineWidget } from "../widgets/registry";
import type { WorkspaceServices } from "../widgets/WorkspaceHost";
import { settingsTabRequest } from "./settings/fieldDrafts";
import { createStatusBarActions, pickWidget, workspaceWidgets } from "./statusbarActions";

afterEach(() => {
  document.body.innerHTML = "";
  settingsTabRequest.setState({ want: {}, section: {} });
});

const widget = (id: WidgetId) =>
  defineWidget<string>({
    id,
    title: id,
    source: () => createSource<string>({ fetch: async () => "", interval: null }),
    emptyText: "",
    Body: () => null,
  });

function workspaceWith(shown: Partial<Record<WidgetId, boolean>>): WorkspaceServices {
  const settings = createGlobalSettingsStore();
  settings.setState({
    settings: {
      workspace: {
        widgets: Object.entries(shown).map(([id, visible]) => ({ id, visible })),
      },
    } as unknown as EffectiveSettings,
  });
  return {
    widgets: [widget("git"), widget("agents"), widget("claude")],
    settings,
    openFile: vi.fn(),
  };
}

/** A widget's header button inside its section, as WidgetFrame renders it. */
function header(projectId: string, id: WidgetId) {
  const section = document.createElement("section");
  section.scrollIntoView = vi.fn();
  const button = document.createElement("button");
  button.id = `widget-${projectId}-${id}-title`;
  section.append(button);
  document.body.append(section);
  return { section, button };
}

async function setup(workspace: WorkspaceServices | null = null) {
  const store = createProjectStore(new FakeBackend());
  const id = (await store.getState().open("/p/a"))!;
  const openSettings = vi.fn((_projectId: string) => undefined);
  const actions = createStatusBarActions({
    store,
    workspace,
    openSettings,
    defer: (fn) => fn(),
  });
  const project = () => store.getState().projects.find((p) => p.id === id)!.state;
  return { store, id, actions, openSettings, project };
}

describe("statusbar actions (T-INV-51)", () => {
  it("Git: the left panel shown, the Workspace tab, the Git widget expanded and scrolled to", async () => {
    const { store, id, actions, project } = await setup();
    store.getState().updateLayout(id, (l) => ({ ...l, explorerVisible: false }));
    store.getState().setWidgetCollapsed(id, "git", true);
    const { section, button } = header(id, "git");
    actions.showGit!(false);
    expect(project().layout.explorerVisible).toBe(true);
    expect(project().workspace!.tab).toBe("workspace");
    expect(project().workspace!.collapsed).not.toContain("git");
    expect(section.scrollIntoView).toHaveBeenCalled();
    // A pointer click leaves the focus to focus return (T-UX-01) ...
    expect(button).not.toHaveFocus();
    // ... Enter / Space move it to the widget.
    actions.showGit!(true);
    expect(button).toHaveFocus();
  });

  it("Claude: the Agents widget, or the Claude widget when Agents is hidden", async () => {
    const both = await setup(workspaceWith({ git: true, agents: true, claude: true }));
    both.store.getState().setWidgetCollapsed(both.id, "agents", true);
    both.actions.showAgents!(true);
    expect(both.project().workspace!.collapsed).not.toContain("agents");

    const claudeOnly = await setup(workspaceWith({ agents: false, claude: true }));
    const { button } = header(claudeOnly.id, "claude");
    claudeOnly.store.getState().setWidgetCollapsed(claudeOnly.id, "claude", true);
    claudeOnly.actions.showAgents!(true);
    expect(claudeOnly.project().workspace!.collapsed).not.toContain("claude");
    expect(button).toHaveFocus();
  });

  it("a widget the project does not show: the Workspace tab alone", async () => {
    const { actions, project } = await setup(workspaceWith({ agents: true }));
    actions.showGit!(false);
    expect(project().workspace!.tab).toBe("workspace");
    expect(pickWidget(["agents"], ["git"])).toBeNull();
    expect(pickWidget(null, ["git"])).toBe("git");
    expect(workspaceWidgets(null, "p")).toBeNull();
  });

  it("usage: Settings opened at Global › Claude usage", async () => {
    const { id, actions, openSettings } = await setup();
    actions.showUsage!(true);
    expect(openSettings).toHaveBeenCalledWith(id);
    expect(settingsTabRequest.getState().want[id]).toBe("global");
    expect(settingsTabRequest.getState().section[id]).toEqual({
      tab: "global",
      id: "settings-usage",
      focus: true,
    });
    // Without Settings the field has no action (it stays text).
    const store = createProjectStore(new FakeBackend());
    expect(createStatusBarActions({ store, workspace: null }).showUsage).toBeUndefined();
  });

  it("“Claude: asking in …”: that project becomes the active one", async () => {
    const { store, id, actions } = await setup();
    const other = (await store.getState().open("/p/b"))!;
    expect(store.getState().activeId).toBe(other);
    actions.showProject!(id);
    expect(store.getState().activeId).toBe(id);
    actions.showProject!("gone");
    expect(store.getState().activeId).toBe(id);
  });
});
