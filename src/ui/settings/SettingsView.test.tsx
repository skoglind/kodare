// T-M9-06 — the Settings view's Widgets section (AC-M9-16); per project since D-109..D-111.
import { requestSettingsTab, settingsTabRequest } from "./fieldDrafts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type {
  EffectiveSettings,
  JiraTest,
  StatuslineStatus,
  TokenStatus,
  WidgetSetting,
} from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createGlobalSettingsStore, DEFAULT_WIDGETS } from "../../state/settingsStore";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import { createKodareMdDrafts } from "../../state/kodareMdDrafts";
import { fakePlan } from "../../state/kodareMdDrafts.testkit";
import { createProjectTrust } from "../../state/projectTrust";
import { ATLASSIAN_TOKEN_URL, builtJql, SettingsView } from "./SettingsView";

/** Complete settings with `patch` over the defaults. */
const full = (patch: Partial<EffectiveSettings> = {}): EffectiveSettings => ({
  terminal: {
    fontSize: 13,
    scrollback: 10000,
    shell: null,
    prompt: "> ",
    focusReturn: true,
    fontFamily: "",
    cursorStyle: "block",
    cursorBlink: true,
  },
  explorer: { exclude: ["target"], showExcluded: false, showKodareFolder: false },
  search: { includeIgnored: false },
  aiWorkspace: { defaultDirectory: "workspace", projectDirectory: null },
  claude: {
    autoStart: true,
    autoInstall: false,
    path: null,
    resumeFromWorklog: true,
    pollSeconds: 15,
    pollUnfocusedSeconds: 60,
    notifyWaiting: false,
    followTheme: true,
    models: ["default", "opus", "sonnet", "haiku", "fable"],
    efforts: ["low", "medium", "high", "xhigh", "max", "auto"],
  },
  workspace: {
    widgets: [...DEFAULT_WIDGETS],
    agents: { max: 10, showCompleted: false },
    github: { notifications: true, showOwner: true, repos: null },
  },
  jira: {
    url: "https://acme.atlassian.net",
    email: null,
    statusCategories: ["To Do", "In Progress"],
    projects: [],
    refreshMinutes: 5,
  },
  keyboard: { shortcuts: {} },
  documents: {
    keepDrafts: false,
    fontFamily: "",
    fontSize: 13,
    defaultMode: "view",
    tabWidth: 4,
    inlineBlame: true,
  },
  // The default since T-THEME-e (DEC-000017 `theme_default`).
  appearance: { theme: "system", zoom: 100 },
  updates: { check: false },
  integration: { autoInstall: false },
  rendering: { safe: false },
  decisions: { archiveAfterDays: 30, tellClaude: true },
  tasks: { archiveAfterDays: 30 },
  ...patch,
});

/** The Settings view of project p1 (its widgets as `widgets`), on `tab`. */
function setup(widgets: WidgetSetting[], tab: "project" | "global" = "project") {
  const store = createGlobalSettingsStore();
  store.setState({ settings: full(), version: "g1" });
  const projects = createProjectSettingsStore();
  const loaded = (w: WidgetSetting[], version: string) =>
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full({
        workspace: {
          widgets: w,
          agents: { max: 10, showCompleted: false },
          github: { notifications: true, showOwner: true, repos: null },
        },
      }),
      version,
    });
  loaded(widgets, "v1");
  const write = vi.fn(async (_patch: unknown, _baseline: string | null) => undefined);
  const writeProject = vi.fn(async (_id: string, _patch: unknown, _b: string | null) => undefined);
  render(
    <SettingsView
      projectId="p1"
      services={{
        store,
        write,
        project: { store: projects, name: () => "p1", write: writeProject },
      }}
    />,
  );
  if (tab === "global") fireEvent.click(screen.getByRole("tab", { name: "Global" }));
  const rows = () =>
    screen
      .getAllByRole("list", { name: /^Widgets in/ })
      .flatMap((list) => within(list).getAllByRole("listitem"))
      .map((li) => {
        // A widget's subgroup: its title is its show checkbox (D-105).
        const title = within(li).getAllByRole("heading")[0]!;
        return `${title.textContent!.trim()}:${(within(title).getByRole("checkbox") as HTMLInputElement).checked}`;
      });
  return { store, write, writeProject, loaded, rows };
}

const W = (id: WidgetSetting["id"], visible = true): WidgetSetting => ({ id, visible });

describe("SettingsView", () => {
  it("a close question's Show switches to the tab it asks for (T-INV-05, RV-03 rest)", () => {
    setup([], "global");
    expect(screen.getByRole("tab", { name: "Global" })).toHaveAttribute("aria-selected", "true");
    act(() => requestSettingsTab("p1", "project"));
    expect(screen.getByRole("tab", { name: "Project: p1" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(settingsTabRequest.getState().want).toEqual({});
  });

  it("a section asked for is scrolled to on its tab, its heading focused when asked (T-INV-51)", () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      setup([], "project");
      act(() => requestSettingsTab("p1", "global", { id: "settings-agents-refresh", focus: true }));
      expect(screen.getByRole("tab", { name: "Global" })).toHaveAttribute("aria-selected", "true");
      const heading = screen.getByRole("heading", { name: "Agents widget refresh" });
      expect(heading).toHaveFocus();
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(settingsTabRequest.getState().section).toEqual({});
      // A section the tab does not have (no usage services here) is given up, not kept for later.
      act(() => requestSettingsTab("p1", "global", { id: "settings-usage" }));
      expect(settingsTabRequest.getState().section).toEqual({});
      expect(scroll).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Element.prototype.scrollIntoView = original;
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("KODARE.md: Kodare's section is written at once (a missing file created); the text opens in Documents (D-107, DEC-000040)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const baseline = { mtimeNs: "1", size: 2, sha256: "a" };
    const read = vi.fn(async () => null as { text: string; baseline: typeof baseline } | null);
    const write = vi.fn(async (_id: string, _text: string, _b: unknown) => ({
      kind: "saved" as const,
      baseline,
    }));
    const open = vi.fn(async (_id: string) => undefined);
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(async () => undefined),
          project: {
            store: createProjectSettingsStore(),
            name: () => "Kodare",
            write: vi.fn(async () => undefined),
            kodareMd: createKodareMdDrafts({ read, write, plan: fakePlan }),
            openKodareMd: open,
          },
        }}
      />,
    );
    const section = within(await screen.findByRole("region", { name: "KODARE.md" }));
    expect(await section.findByText(/no KODARE.md yet/)).toBeInTheDocument();
    expect(read).toHaveBeenCalledWith("p1");
    // No editor in Settings: the text is Documents' (DEC-000040 `kodare_md`).
    expect(section.queryByRole("textbox")).toBeNull();
    expect(section.getByRole("button", { name: "Open in Documents" })).toBeDisabled();
    // A new file takes the section at once, without a preview.
    const add = await section.findByRole("button", { name: "Add Kodare's section" });
    await act(async () => fireEvent.click(add));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith("p1", "SECTION\n\n", null));
    expect(await section.findByText(/is up to date/)).toBeInTheDocument();
    const openButton = section.getByRole("button", { name: "Open in Documents" });
    expect(openButton).toBeEnabled();
    await act(async () => fireEvent.click(openButton));
    expect(open).toHaveBeenCalledWith("p1");
    // Check again reads the file as it is.
    read.mockResolvedValueOnce({ text: "Mine\n", baseline });
    await act(async () => fireEvent.click(section.getByRole("button", { name: "Check again" })));
    expect(await section.findByText(/not in KODARE.md/)).toBeInTheDocument();
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("the project's own settings are shown and written for that project only (D-103)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      version: "p1v",
    });
    setProjectSettings(projects, "p2", {
      github: { notifications: false, showOwner: false },
      version: "p2v",
    });
    const writeProject = vi.fn(
      async (_id: string, _patch: unknown, _b: string | null) => undefined,
    );
    const write = vi.fn(async () => undefined);
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write,
          project: { store: projects, name: (id) => `<i>${id}</i>`, write: writeProject },
        }}
      />,
    );
    // In the GitHub widget's subgroup (D-105).
    const section = screen.getByRole("region", { name: "GitHub" });
    expect(section).toHaveTextContent("For <i>p1</i> on this machine");
    const owner = within(section).getByRole("checkbox", {
      name: "Show the owner in repository names",
    });
    expect(owner).toBeChecked();
    await act(async () => fireEvent.click(owner));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "workspace.github.showOwner", value: false }],
      "p1v",
    );
    expect(write).not.toHaveBeenCalled();
    expect(section).toHaveTextContent("Saved.");
    writeProject.mockRejectedValueOnce(new IpcError("Changed", "settings.json changed on disk"));
    await act(async () =>
      fireEvent.click(within(section).getByRole("checkbox", { name: "Show notifications" })),
    );
    expect(within(section).getByRole("alert")).toHaveTextContent("changed on disk");
    // The section follows the store: another read of p1's file shows its values.
    act(() =>
      setProjectSettings(projects, "p1", {
        github: { notifications: false, showOwner: false },
        version: "p1w",
      }),
    );
    expect(within(section).getByRole("checkbox", { name: "Show notifications" })).not.toBeChecked();
  });

  it("including Git-ignored files in search is the project's own setting, off by default (H9, D-137)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full(),
      version: "p1v",
    });
    const writeProject = vi.fn(
      async (_id: string, _patch: unknown, _b: string | null) => undefined,
    );
    const write = vi.fn(async () => undefined);
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write,
          project: { store: projects, name: (id) => id, write: writeProject },
        }}
      />,
    );
    const section = screen.getByRole("region", { name: "Files and search" });
    const box = within(section).getByRole("checkbox", { name: "Include Git-ignored files" });
    expect(box).not.toBeChecked();
    await act(async () => fireEvent.click(box));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "search.includeIgnored", value: true }],
      "p1v",
    );
    expect(write).not.toHaveBeenCalled();
    expect(section).toHaveTextContent("Saved.");
    act(() =>
      setProjectSettings(projects, "p1", {
        github: { notifications: true, showOwner: true },
        settings: full({ search: { includeIgnored: true } }),
        version: "p1w",
      }),
    );
    expect(
      within(section).getByRole("checkbox", { name: "Include Git-ignored files" }),
    ).toBeChecked();
  });

  it("the Project tab holds every widget setting, Jira's site and the AI workspace folder; Global the shared ones (D-111)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    const own = full({
      aiWorkspace: { defaultDirectory: "workspace", projectDirectory: "docs/ai" },
      workspace: {
        widgets: [W("git", false), W("agents"), W("jira"), W("github")],
        agents: { max: 3, showCompleted: true },
        github: { notifications: true, showOwner: true, repos: null },
      },
      jira: {
        url: "https://team.atlassian.net",
        email: "me@team.se",
        statusCategories: ["Done"],
        projects: ["KOD"],
        refreshMinutes: 7,
      },
    });
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: own,
      version: "p1v",
    });
    const writeProject = vi.fn(
      async (_id: string, _patch: unknown, _b: string | null) => undefined,
    );
    const write = vi.fn(async (_patch: unknown, _b: string | null) => undefined);
    const jiraTest = vi.fn(async (_id: string) => ({ kind: "ok", displayName: "A" }) as const);
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write,
          jiraTest,
          project: { store: projects, name: (id) => id, write: writeProject },
        }}
      />,
    );
    // The Project tab first: only the project's own choices.
    expect(screen.getByRole("tab", { name: "Project: p1" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const panel = () => screen.getByRole("tabpanel");
    expect(panel()).toHaveTextContent("For p1 only");
    expect(screen.queryByRole("button", { name: "Use the global widget settings" })).toBeNull();
    expect(screen.queryByRole("region", { name: "General" })).toBeNull();
    const git = screen.getByRole("checkbox", { name: "Git" });
    expect(git).not.toBeChecked();
    await act(async () => fireEvent.click(git));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "workspace.widgets", value: [W("git"), W("agents"), W("jira"), W("github")] }],
      "p1v",
    );
    expect(screen.getByRole("spinbutton", { name: "Agents shown at most" })).toHaveValue(3);
    expect(screen.queryByRole("spinbutton", { name: "Agents refresh (seconds)" })).toBeNull();
    // Jira: the whole connection is the project's, written in its file, tested with its site.
    const form = screen.getByRole("form", { name: "Jira connection" });
    expect(within(form).getByLabelText("Site")).toHaveValue("https://team.atlassian.net");
    expect(within(form).getByLabelText(/Refresh every/)).toHaveValue(7);
    fireEvent.change(within(form).getByLabelText(/Projects/), { target: { value: "abc" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [
        // The site was not changed: not written (D-147).
        { key: "jira.email", value: "me@team.se" },
        { key: "jira.refreshMinutes", value: 7 },
        { key: "jira.statusCategories", value: ["Done"] },
        { key: "jira.projects", value: ["ABC"] },
      ],
      "p1v",
    );
    await act(async () =>
      fireEvent.click(within(form).getByRole("button", { name: "Test connection" })),
    );
    expect(jiraTest).toHaveBeenCalledWith("p1");
    // GitHub's choices are here.
    expect(screen.getByRole("region", { name: "GitHub" })).toHaveTextContent("Show notifications");
    // The AI workspace folder.
    const folder = within(screen.getByRole("region", { name: "AI workspace" })).getByRole(
      "textbox",
      { name: "Folder" },
    );
    expect(folder).toHaveValue("docs/ai");
    fireEvent.change(folder, { target: { value: " notes " } });
    await act(async () => fireEvent.blur(folder));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: "notes" }],
      "p1v",
    );
    fireEvent.change(folder, { target: { value: "" } });
    await act(async () => fireEvent.blur(folder));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: null }],
      "p1v",
    );
    // A folder outside the project is written as typed (T-M5-06); the hint says what is taken.
    expect(screen.getByRole("region", { name: "AI workspace" })).toHaveTextContent(
      "or outside it (../ai, ~/ai/project or an absolute path)",
    );
    fireEvent.change(folder, { target: { value: "../ai" } });
    await act(async () => fireEvent.blur(folder));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: "../ai" }],
      "p1v",
    );
    // A value the backend refuses shows its reason.
    const refusal = "aiWorkspace.directory must not contain control characters";
    writeProject.mockRejectedValueOnce(new IpcError("Invalid", refusal));
    fireEvent.change(folder, { target: { value: "x" } });
    await act(async () => fireEvent.blur(folder));
    expect(await screen.findByRole("alert")).toHaveTextContent(refusal);
    expect(write).not.toHaveBeenCalled();
    // The Global tab: General and Claude Code only, written in the global file; no widgets.
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "General",
      "Claude Code",
    ]);
    expect(screen.queryByRole("checkbox", { name: "Git" })).toBeNull();
    expect(screen.queryByRole("form", { name: "Jira connection" })).toBeNull();
    expect(screen.queryByRole("region", { name: "GitHub" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "AI workspace" })).toBeNull();
    expect(screen.getByRole("spinbutton", { name: "Agents refresh (seconds)" })).toHaveValue(15);
  });

  it("without a project there are no widget settings; it says where they are", () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    render(<SettingsView services={{ store, write: vi.fn() }} />);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("region", { name: "GitHub" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Jira" })).toBeNull();
    expect(screen.getByText(/open Settings in a project/)).toBeInTheDocument();
  });

  it("keyboard shortcuts: a key press in the field sets them; Backspace turns one off; Reset; clashes said (D-108)", async () => {
    const t = setup([W("git")], "global");
    // Folded (DEC-000040 `shortcuts`): every action behind Show all.
    fireEvent.click(screen.getByRole("button", { name: /^Show all \(/ }));
    const field = screen.getByRole("textbox", { name: "Keys: Show or hide the Explorer" });
    expect(field).toHaveValue("Ctrl+Shift+B");
    // The reset × shows only for a shortcut changed from its default.
    expect(screen.queryByRole("button", { name: "Reset: Show or hide the Explorer" })).toBeNull();
    await act(async () => fireEvent.keyDown(field, { key: "e", ctrlKey: true, altKey: true }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "keyboard.shortcuts", value: { toggleExplorer: "Ctrl+Alt+E" } }],
      "g1",
    );
    // The project tabs take modifiers only, from a digit press.
    const tabsField = screen.getByRole("textbox", { name: /^Keys: Project tab/ });
    expect(tabsField).toHaveValue("Alt+1…9");
    await act(async () => fireEvent.keyDown(tabsField, { key: "x", ctrlKey: true }));
    await act(async () => fireEvent.keyDown(tabsField, { key: "2", ctrlKey: true, altKey: true }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "keyboard.shortcuts", value: { selectProject: "Ctrl+Alt" } }],
      "g1",
    );
    // As read back: an override, its Reset, and a clash.
    act(() =>
      t.store.setState({
        settings: full({
          keyboard: { shortcuts: { toggleExplorer: "Ctrl+Shift+D", quickOpen: "" } },
        }),
      }),
    );
    expect(screen.getByRole("textbox", { name: "Keys: Quick open" })).toHaveValue("");
    expect(screen.getAllByText(/Also used for: Show or hide Documents/)).toHaveLength(1);
    // Ctrl+N stays the shell's in a terminal (T-INV-56, DEC-000015); F6 cycles the panels.
    expect(
      screen.getByText(/Not in a terminal: there the shell gets the keys/),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Keys: Next panel" })).toHaveValue("F6");
    expect(screen.getByRole("textbox", { name: "Keys: Focus the Explorer" })).toHaveValue("");
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: "Reset: Show or hide the Explorer" })),
    );
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "keyboard.shortcuts", value: { quickOpen: "" } }],
      "g1",
    );
    await act(async () =>
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Keys: New document" }), {
        key: "Backspace",
      }),
    );
    expect(t.write).toHaveBeenLastCalledWith(
      [
        {
          key: "keyboard.shortcuts",
          value: { toggleExplorer: "Ctrl+Shift+D", quickOpen: "", newDocument: "" },
        },
      ],
      "g1",
    );
  });

  it("the decision shortcuts are off with suggested keys, taken with one click (T-INV-48, WB-26)", async () => {
    const t = setup([W("git")], "global");
    const field = screen.getByRole("textbox", { name: "Keys: Open the next waiting decision" });
    expect(field).toHaveValue("");
    expect(screen.getByText("Off by default; suggested: Ctrl+Alt+N")).toBeInTheDocument();
    await act(async () =>
      fireEvent.click(
        screen.getByRole("button", { name: "Use Ctrl+Alt+N: Open the next waiting decision" }),
      ),
    );
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "keyboard.shortcuts", value: { nextDecision: "Ctrl+Alt+N" } }],
      "g1",
    );
    // Taken by another action: said, not offered.
    act(() =>
      t.store.setState({
        settings: full({ keyboard: { shortcuts: { quickOpen: "Ctrl+Alt+I" } } }),
      }),
    );
    expect(
      screen.getByText("Off by default; suggested: Ctrl+Alt+I (already used)"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Use Ctrl\+Alt\+I/ })).toBeNull();
  });

  it("shows only the changed and the suggested shortcuts; the rest behind Show all (DEC-000040)", () => {
    const t = setup([W("git")], "global");
    const shortcuts = within(screen.getByRole("region", { name: "Keyboard shortcuts" }));
    const keys = () => shortcuts.getAllByRole("textbox").map((f) => f.getAttribute("aria-label"));
    // At the defaults: only the ones off with suggested keys (TASK-000090 added the Documents window's).
    expect(keys()).toEqual([
      "Keys: Open the next waiting decision",
      "Keys: Open the Decision Inbox window",
      "Keys: Open the Documents window",
    ]);
    // A changed one is shown, and so is the one whose keys it now clashes with.
    act(() =>
      t.store.setState({
        settings: full({ keyboard: { shortcuts: { toggleExplorer: "Ctrl+Shift+D" } } }),
      }),
    );
    expect(keys()).toEqual(
      expect.arrayContaining(["Keys: Show or hide the Explorer", "Keys: Show or hide Documents"]),
    );
    expect(keys()).toHaveLength(5);
    const all = shortcuts.getByRole("button", { name: /^Show all \(\d+\)$/ });
    expect(all).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(all);
    expect(keys().length).toBeGreaterThan(20);
    fireEvent.click(shortcuts.getByRole("button", { name: "Show only the changed" }));
    expect(keys()).toHaveLength(5);
  });

  it("is grouped: Widgets and This project; Global: General, Claude Code (D-105, D-111)", () => {
    setup([W("git"), W("agents"), W("jira")]);
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Widgets",
      "This project",
    ]);
    const agents = within(screen.getByRole("region", { name: "Agents" }));
    expect(agents.getByRole("checkbox", { name: "Agents" })).toBeChecked();
    expect(agents.getByRole("spinbutton", { name: "Agents shown at most" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    const general = within(screen.getByRole("region", { name: "General" }));
    expect(general.getByRole("region", { name: "Terminals" })).toBeInTheDocument();
    // SET-11: the left panel is the Explorer everywhere; the Documents settings together.
    expect(general.getByRole("region", { name: "Explorer" })).toBeInTheDocument();
    expect(
      within(general.getByRole("region", { name: "Documents" })).getByRole("checkbox", {
        name: "Keep drafts of unsaved documents for crash recovery",
      }),
    ).toBeInTheDocument();
    // No introduction under the title.
    expect(screen.queryByText(/Global settings \(/)).toBeNull();
  });

  it("a widget change is saved at once against the version read (F14-13)", async () => {
    const t = setup([W("git"), W("jira"), W("agents")]);
    expect(t.rows()).toEqual(["Git:true", "Agents:true", "Jira:true"]);
    // No Save for the list (Jira's own form has one).
    expect(
      within(screen.getByRole("list", { name: "Widgets in Workspace" })).queryByRole("button", {
        name: "Save",
      }),
    ).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("checkbox", { name: "Jira" })));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "workspace.widgets", value: [W("git"), W("jira", false), W("agents")] }],
      "v1",
    );
    expect(screen.getByRole("status")).toHaveTextContent("Saved.");
    act(() => t.loaded([W("git"), W("jira", false), W("agents")], "v2"));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Move Agents up" })));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "workspace.widgets", value: [W("agents"), W("jira", false), W("git")] }],
      "v2",
    );
    expect(screen.getByRole("button", { name: "Move Git up" })).toBeDisabled();
  });

  it("only the Workspace widgets can be reordered; the ones with a tab of their own only turn on or off (D-099)", () => {
    setup([W("git"), W("activity"), W("agents"), W("jira")]);
    const workspace = within(screen.getByRole("list", { name: "Widgets in Workspace" }));
    expect(
      workspace
        .getAllByRole("listitem")
        .map((li) => within(li).getAllByRole("heading")[0]!.textContent!.trim()),
    ).toEqual(["Git", "Agents"]);
    expect(screen.getByRole("button", { name: "Move Agents down" })).toBeDisabled();
    const tabs = within(screen.getByRole("list", { name: "Widgets in tabs of their own" }));
    expect(
      tabs
        .getAllByRole("heading")
        .map((h) => (within(h).getByRole("checkbox") as HTMLInputElement).checked),
    ).toEqual([true, true]);
    expect(tabs.queryByRole("button", { name: /^Move/ })).toBeNull();
  });

  it("shows and hides the Tasks and Decisions widgets and their tabs each on its own (TASK-000051)", async () => {
    const list = [W("decisions"), W("tasks"), W("git"), W("tasksTab"), W("decisionsTab")];
    const t = setup(list);
    const workspace = within(screen.getByRole("list", { name: "Widgets in Workspace" }));
    expect(workspace.getByRole("checkbox", { name: "Tasks" })).toBeChecked();
    expect(workspace.getByRole("checkbox", { name: "Decisions" })).toBeChecked();
    const tabs = within(screen.getByRole("list", { name: "Widgets in tabs of their own" }));
    expect(tabs.getAllByRole("heading", { level: 4 }).map((h) => h.textContent!.trim())).toEqual([
      "Tasks tab",
      "Decisions tab",
    ]);
    // The tabs are not reordered with the Workspace widgets.
    expect(tabs.queryByRole("button", { name: /^Move/ })).toBeNull();
    await act(async () => fireEvent.click(tabs.getByRole("checkbox", { name: "Tasks tab" })));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [
        {
          key: "workspace.widgets",
          value: [W("decisions"), W("tasks"), W("git"), W("tasksTab", false), W("decisionsTab")],
        },
      ],
      "v1",
    );
    act(() =>
      t.loaded(
        [W("decisions"), W("tasks"), W("git"), W("tasksTab", false), W("decisionsTab")],
        "v2",
      ),
    );
    await act(async () => fireEvent.click(workspace.getByRole("checkbox", { name: "Decisions" })));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [
        {
          key: "workspace.widgets",
          value: [
            W("decisions", false),
            W("tasks"),
            W("git"),
            W("tasksTab", false),
            W("decisionsTab"),
          ],
        },
      ],
      "v2",
    );
  });

  it("every writable setting is here and saved as it changes; a refusal is said (AC-M9-03, F14-13)", async () => {
    const t = setup([W("git"), W("agents")]);
    const max = screen.getByRole("spinbutton", { name: "Agents shown at most" });
    fireEvent.change(max, { target: { value: "25" } });
    await act(async () => fireEvent.blur(max));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "workspace.agents.max", value: 25 }],
      "v1",
    );
    t.writeProject.mockRejectedValueOnce(
      new IpcError("Changed", "settings.json changed on disk since Kodare read it"),
    );
    await act(async () =>
      fireEvent.click(screen.getByRole("checkbox", { name: "Show finished agents" })),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("changed on disk since Kodare read it");
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    await act(async () =>
      fireEvent.click(screen.getByRole("checkbox", { name: "Show excluded files" })),
    );
    expect(t.write).toHaveBeenLastCalledWith([{ key: "explorer.showExcluded", value: true }], "g1");
    // T-INV-35 (WA-08): the inline blame can be turned off (on by default).
    const blame = screen.getByRole("checkbox", { name: "Show Git blame on the caret's line" });
    expect(blame).toBeChecked();
    await act(async () => fireEvent.click(blame));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "documents.inlineBlame", value: false }],
      "g1",
    );
    // T-INV-19: the desktop notification that Claude Code waits is opt-in (off by default).
    const notifyWaiting = screen.getByRole("checkbox", {
      name: "Desktop notification when Claude Code asks or waits for you",
    });
    expect(notifyWaiting).not.toBeChecked();
    await act(async () => fireEvent.click(notifyWaiting));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "claude.notifyWaiting", value: true }], "g1");
    // T-THEME-d (DEC-000017 `claude_theme`): Claude Code's theme follows Kodare's unless turned off (on by default).
    const followTheme = screen.getByRole("checkbox", { name: "Claude Code follows the theme" });
    expect(followTheme).toBeChecked();
    await act(async () => fireEvent.click(followTheme));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "claude.followTheme", value: false }], "g1");
    // T-DEC-07 (DEC-000014 `tell_claude` = auto): the line after an answer is on by default and can be turned off.
    const tellClaude = screen.getByRole("checkbox", {
      name: "Tell Claude Code when you answer a decision",
    });
    expect(tellClaude).toBeChecked();
    await act(async () => fireEvent.click(tellClaude));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "decisions.tellClaude", value: false }], "g1");
    // T-INV-27 (DEC-000016): the daily check for a new version is opt-in (off by default).
    const updates = screen.getByRole("checkbox", { name: "Check for a new version once a day" });
    expect(updates).not.toBeChecked();
    await act(async () => fireEvent.click(updates));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "updates.check", value: true }], "g1");
    const patterns = screen.getByRole("textbox", { name: "Excluded patterns" });
    fireEvent.change(patterns, { target: { value: "target\n node_modules \n\n" } });
    await act(async () => fireEvent.blur(patterns));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "explorer.exclude", value: ["target", "node_modules"] }],
      "g1",
    );
    // DEC-000040: the prompt and the unfocused Agents refresh are keys of the file only, changed by hand.
    expect(screen.queryByRole("textbox", { name: "Prompt" })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: /unfocused/ })).toBeNull();
    // The AI workspace default (F-M5-10): written as typed (the backend checks it as the reader does); emptied, the
    // key is removed so Kodare's default applies.
    const aiws = within(screen.getByRole("region", { name: "AI workspace" })).getByRole("textbox", {
      name: "Default folder",
    });
    expect(aiws).toHaveValue("workspace");
    fireEvent.change(aiws, { target: { value: " ~/ai/notes " } });
    await act(async () => fireEvent.blur(aiws));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "aiWorkspace.defaultDirectory", value: "~/ai/notes" }],
      "g1",
    );
    fireEvent.change(aiws, { target: { value: "" } });
    await act(async () => fireEvent.blur(aiws));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "aiWorkspace.defaultDirectory", value: null }],
      "g1",
    );
    t.write.mockRejectedValueOnce(
      new IpcError("Invalid", "aiWorkspace.defaultDirectory must not contain control characters"),
    );
    fireEvent.change(aiws, { target: { value: "a\u0007b" } });
    await act(async () => fireEvent.blur(aiws));
    // SET-03: said next to the field (no key name), and the field shows the file's value again.
    const aiwsRow = aiws.closest(".settings__row") as HTMLElement;
    expect(within(aiwsRow).getByRole("alert")).toHaveTextContent(
      "Not saved: aiWorkspace.defaultDirectory must not contain control characters",
    );
    expect(aiws).toHaveValue("workspace");
    // Keys that run programs are changed by hand (D-077); since DEC-000040 they are not shown here either.
    expect(screen.getByRole("region", { name: "Terminals" })).not.toHaveTextContent("login shell");
    expect(screen.queryByText(/Program, installer/)).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Shell" })).toBeNull();
  });

  it("chooses the theme in General › Appearance, saved at once (T-THEME-c, D-198)", async () => {
    const t = setup([W("git")], "global");
    const appearance = screen.getByRole("region", { name: "Appearance" });
    const theme = within(appearance).getByRole("combobox", { name: "Theme" });
    // The default follows the system (T-THEME-e).
    expect(theme).toHaveValue("system");
    expect(
      within(theme)
        .getAllByRole("option")
        .map((o) => o.textContent),
    ).toEqual(["Same as the system", "Dark", "Light"]);
    await act(async () => fireEvent.change(theme, { target: { value: "light" } }));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "appearance.theme", value: "light" }], "g1");
    // The file is the truth: a reload shows its value.
    act(() =>
      t.store.setState({
        settings: full({ appearance: { theme: "dark", zoom: 100 } }),
        version: "g2",
      }),
    );
    expect(theme).toHaveValue("dark");
  });

  it("turns safe rendering on in General › System and says it needs a restart (T-INV-72)", async () => {
    const t = setup([W("git")], "global");
    // DEC-000040 `system_group`: Updates and Rendering are one subgroup.
    const rendering = screen.getByRole("region", { name: "System" });
    expect(
      within(rendering).getByRole("checkbox", { name: "Check for a new version once a day" }),
    ).toBeInTheDocument();
    const safe = within(rendering).getByRole("checkbox", { name: "Safe rendering" });
    expect(safe).not.toBeChecked();
    expect(rendering).toHaveTextContent("WEBKIT_DISABLE_DMABUF_RENDERER=1");
    expect(rendering).toHaveTextContent("kodare --safe-rendering");
    expect(within(rendering).queryByText(/start it again/)).toBeNull();
    await act(async () => fireEvent.click(safe));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "rendering.safe", value: true }], "g1");
    // The file's value arrives; it differs from the one Kodare started with.
    act(() => t.store.setState({ settings: full({ rendering: { safe: true } }), version: "g2" }));
    expect(safe).toBeChecked();
    expect(within(rendering).getByText(/start it again/)).toHaveTextContent(
      "Quit Kodare and start it again to turn safe rendering on.",
    );
    // Back to the value it was opened with: nothing to restart for.
    act(() => t.store.setState({ settings: full({ rendering: { safe: false } }), version: "g3" }));
    expect(within(rendering).queryByText(/start it again/)).toBeNull();
  });

  it("sets the zoom, the fonts, the cursor and the default text mode (T-INV-73)", async () => {
    const t = setup([W("git")], "global");
    const appearance = screen.getByRole("region", { name: "Appearance" });
    const zoom = within(appearance).getByRole("combobox", { name: "Zoom" });
    expect(zoom).toHaveValue("100");
    await act(async () => fireEvent.change(zoom, { target: { value: "125" } }));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "appearance.zoom", value: 125 }], "g1");
    // The editor font, under Documents (DEC-000040 `editor_font`): empty removes the key (Kodare's monospace font).
    const documents = screen.getByRole("region", { name: "Documents" });
    expect(within(appearance).queryByRole("textbox", { name: "Editor font" })).toBeNull();
    const editorFont = within(documents).getByRole("textbox", { name: "Editor font" });
    fireEvent.change(editorFont, { target: { value: " Iosevka " } });
    await act(async () => fireEvent.keyDown(editorFont, { key: "Enter" }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "documents.fontFamily", value: "Iosevka" }],
      "g1",
    );
    act(() =>
      t.store.setState({
        settings: full({
          documents: {
            keepDrafts: false,
            fontFamily: "Iosevka",
            fontSize: 13,
            defaultMode: "view",
            tabWidth: 4,
            inlineBlame: true,
          },
          appearance: { theme: "system", zoom: 115 },
        }),
        version: "g2",
      }),
    );
    // A zoom set by hand between the steps is shown among them.
    expect(zoom).toHaveValue("115");
    fireEvent.change(editorFont, { target: { value: "" } });
    await act(async () => fireEvent.keyDown(editorFont, { key: "Enter" }));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "documents.fontFamily", value: null }], "g2");
    const size = within(documents).getByRole("spinbutton", { name: "Editor font size" });
    fireEvent.change(size, { target: { value: "15" } });
    await act(async () => fireEvent.keyDown(size, { key: "Enter" }));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "documents.fontSize", value: 15 }], "g2");

    const terminals = screen.getByRole("region", { name: "Terminals" });
    const cursor = within(terminals).getByRole("combobox", { name: "Cursor" });
    expect(cursor).toHaveValue("block");
    await act(async () => fireEvent.change(cursor, { target: { value: "bar" } }));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "terminal.cursorStyle", value: "bar" }], "g2");
    await act(async () =>
      fireEvent.click(within(terminals).getByRole("checkbox", { name: "Blinking cursor" })),
    );
    expect(t.write).toHaveBeenLastCalledWith([{ key: "terminal.cursorBlink", value: false }], "g2");
    const font = within(terminals).getByRole("textbox", { name: "Font" });
    fireEvent.change(font, { target: { value: '"Fira Code", monospace' } });
    await act(async () => fireEvent.keyDown(font, { key: "Enter" }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "terminal.fontFamily", value: '"Fira Code", monospace' }],
      "g2",
    );

    const files = screen.getByRole("region", { name: "Documents" });
    const mode = within(files).getByRole("combobox", { name: "Open text files in" });
    expect(mode).toHaveValue("view");
    await act(async () => fireEvent.change(mode, { target: { value: "edit" } }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "documents.defaultMode", value: "edit" }],
      "g2",
    );
  });

  it("follows the file; shows the Claude Code and Jira settings", () => {
    const t = setup([W("git"), W("agents"), W("jira")]);
    act(() => t.loaded([W("agents"), W("git", false), W("jira")], "v2"));
    expect(t.rows()).toEqual(["Agents:true", "Git:false", "Jira:true"]);
    expect(within(screen.getByRole("region", { name: "Jira" })).getByLabelText("Site")).toHaveValue(
      "https://acme.atlassian.net",
    );
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    expect(screen.getByRole("region", { name: "Claude Code CLI" })).toHaveTextContent(
      "found on PATH or in ~/.local/bin",
    );
  });
});

describe("SettingsView Claude Code CLI (T-M10-01, AC-M10-01)", () => {
  it("shows where claude is, its version, and the test result", async () => {
    const store = createGlobalSettingsStore();
    const test = vi.fn(async () => ({
      ok: false,
      message: "claude agents --json failed: it exited with code 2.",
    }));
    render(
      <SettingsView
        services={{
          store,
          write: vi.fn(),
          claude: {
            info: async () => ({
              discovery: { kind: "found", path: "/home/u/.local/bin/claude", source: "installer" },
              version: "2.1.332",
              problem: null,
            }),
            test,
          },
        }}
      />,
    );
    const section = await screen.findByRole("region", { name: "Claude Code CLI" });
    await screen.findByText("2.1.332");
    expect(section).toHaveTextContent(
      "/home/u/.local/bin/claude (~/.local/bin (official installer))",
    );
    // The version Kodare was tested with (T-INV-31b): this one.
    expect(within(section).getByText("Tested with").nextElementSibling).toHaveTextContent(
      "Claude Code 2.1.332",
    );
    expect(section).not.toHaveTextContent("another version");
    await act(async () => fireEvent.click(within(section).getByRole("button", { name: "Test" })));
    expect(within(section).getByRole("alert")).toHaveTextContent("exited with code 2");
  });

  it("names the tested version and says when the found one is another (T-INV-31b)", async () => {
    render(
      <SettingsView
        services={{
          store: createGlobalSettingsStore(),
          write: vi.fn(),
          claude: {
            info: async () => ({
              discovery: { kind: "found", path: "/usr/bin/claude", source: "path" },
              version: "2.1.400",
              problem: null,
            }),
            test: vi.fn(),
          },
        }}
      />,
    );
    await screen.findByText("2.1.400");
    const section = screen.getByRole("region", { name: "Claude Code CLI" });
    expect(within(section).getByText("Tested with").nextElementSibling).toHaveTextContent(
      "Claude Code 2.1.332; another version may have changed what Kodare reads",
    );
  });

  it("a configured path that is not executable is named", async () => {
    render(
      <SettingsView
        services={{
          store: createGlobalSettingsStore(),
          write: vi.fn(),
          claude: {
            info: async () => ({
              discovery: { kind: "notFound", configured: "/opt/claude" },
              version: null,
              problem: null,
            }),
            test: vi.fn(),
          },
        }}
      />,
    );
    expect(
      await screen.findByText("not found: /opt/claude is not an executable file"),
    ).toBeInTheDocument();
  });
});

describe("SettingsView Jira token (T-M11-01, AC-M11-01..03)", () => {
  it("shows where the token comes from; Save sends it once and clears the field; Remove", async () => {
    const set = vi.fn(async (_t: string, _h: string, _p: string) => ({ kind: "keyring" }) as const);
    const remove = vi.fn(async (_p: string) => ({ kind: "env" }) as const);
    const status = vi.fn(async (_p: string) => ({ kind: "none" }) as const);
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full(),
      version: "p1v",
    });
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(),
          jiraToken: { status, set, remove, confirmSite: vi.fn() },
          project: { store: projects, name: () => "p1", write: vi.fn() },
        }}
      />,
    );
    // The token of this project's site (D-111).
    expect(status).toHaveBeenCalledWith("p1");
    const section = screen.getByRole("region", { name: "Jira" });
    await waitFor(() =>
      expect(within(section).getByText("API token").nextElementSibling).toHaveTextContent(
        "not set",
      ),
    );
    const field = within(section).getByLabelText("New API token") as HTMLInputElement;
    expect(field.type).toBe("password");
    fireEvent.change(field, { target: { value: "secret-token" } });
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Save token" })),
    );
    // With the host shown: the backend refuses when the site is another one now (J4).
    expect(set).toHaveBeenCalledWith("secret-token", "acme.atlassian.net", "p1");
    expect(field.value).toBe("");
    expect(section).toHaveTextContent("stored in the system's credential store");
    expect(section).not.toHaveTextContent("secret-token");
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Remove token" })),
    );
    expect(section).toHaveTextContent("KODARE_JIRA_TOKEN");
  });
});

describe("SettingsView Jira's own search (TASK-000004, WA-25)", () => {
  function renderJql(jql: string | null) {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full({
        jira: {
          url: "https://acme.atlassian.net",
          email: "me@acme.se",
          statusCategories: ["To Do"],
          projects: ["ABC"],
          refreshMinutes: 5,
          jql,
        },
      }),
      version: "p1v",
    });
    const write = vi.fn(async () => undefined);
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(),
          project: { store: projects, name: () => "p1", write },
        }}
      />,
    );
    const form = screen.getByRole("form", { name: "Jira connection" });
    return { form, write };
  }

  it("builtJql mirrors the backend's query", () => {
    expect(builtJql(["To Do", "In Progress"], ["ABC"])).toBe(
      'assignee = currentUser() AND statusCategory in ("To Do", "In Progress") AND project in ("ABC") ORDER BY updated DESC',
    );
    expect(builtJql([], [])).toBe("assignee = currentUser() ORDER BY updated DESC");
  });

  it("shows the built query as the placeholder; a typed JQL turns the filters off and is saved alone", async () => {
    const { form, write } = renderJql(null);
    const field = within(form).getByLabelText("Own search (JQL)");
    expect(field).toHaveAttribute(
      "placeholder",
      'assignee = currentUser() AND statusCategory in ("To Do") AND project in ("ABC") ORDER BY updated DESC',
    );
    expect(within(form).getByRole("group", { name: "Status categories" })).not.toBeDisabled();
    fireEvent.change(field, { target: { value: "sprint in openSprints()\nAND type = Bug" } });
    // One line: a pasted line break becomes a space.
    expect(field).toHaveValue("sprint in openSprints() AND type = Bug");
    expect(within(form).getByRole("group", { name: "Status categories" })).toBeDisabled();
    expect(within(form).getByLabelText("Projects (keys, none for all)")).toBeDisabled();
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    const patch = (
      write.mock.calls[0] as unknown as [string, { key: string; value: unknown }[]]
    )[1];
    expect(patch).toContainEqual({
      key: "jira.jql",
      value: "sprint in openSprints() AND type = Bug",
    });
    expect(patch.map((p) => p.key)).not.toContain("jira.projects");
  });

  it("emptying a saved JQL removes it (null), the built query again", async () => {
    const { form, write } = renderJql("filter = 10001");
    const field = within(form).getByLabelText("Own search (JQL)");
    expect(field).toHaveValue("filter = 10001");
    fireEvent.change(field, { target: { value: "  " } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(write).toHaveBeenCalled());
    const patch = (
      write.mock.calls[0] as unknown as [string, { key: string; value: unknown }[]]
    )[1];
    expect(patch).toContainEqual({ key: "jira.jql", value: null });
  });
});

describe("SettingsView Jira token and site (T-INV-42, WA-42)", () => {
  function renderJira(over: {
    set?: (t: string, h: string, p: string) => Promise<TokenStatus>;
    jiraTest?: () => Promise<JiraTest>;
    url?: string | null;
    openUrl?: (url: string) => Promise<void>;
  }) {
    const set = vi.fn(over.set ?? (async () => ({ kind: "keyring" }) as const));
    const status = vi.fn(async (_p: string) => ({ kind: "none" }) as const);
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full({
        jira: {
          url: over.url === undefined ? "https://acme.atlassian.net" : over.url,
          email: "me@acme.se",
          statusCategories: ["To Do"],
          projects: [],
          refreshMinutes: 5,
        },
      }),
      version: "p1v",
    });
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(),
          jiraTest: over.jiraTest,
          openUrl: over.openUrl,
          jiraToken: { status, set, remove: vi.fn(), confirmSite: vi.fn() },
          project: { store: projects, name: () => "p1", write: vi.fn() },
        }}
      />,
    );
    const section = screen.getByRole("region", { name: "Jira" });
    return { section, set };
  }

  it("names the site's host in the token row and links to the token page", async () => {
    const openUrl = vi.fn(async () => undefined);
    const { section } = renderJira({ openUrl });
    await waitFor(() =>
      expect(within(section).getByText("API token").nextElementSibling).toHaveTextContent(
        "not set (for acme.atlassian.net)",
      ),
    );
    expect(section).toHaveTextContent(
      "First set-up: the site and your e-mail, Save, then an API token",
    );
    fireEvent.click(within(section).getByRole("button", { name: "id.atlassian.com" }));
    expect(openUrl).toHaveBeenCalledWith(ATLASSIAN_TOKEN_URL);
  });

  it("Save token waits while the Site field names another site, or no site is saved", async () => {
    const { section, set } = renderJira({});
    fireEvent.change(within(section).getByLabelText("Site"), {
      target: { value: "https://other.atlassian.net" },
    });
    const field = within(section).getByLabelText("New API token");
    fireEvent.change(field, { target: { value: "secret-token" } });
    const save = within(section).getByRole("button", { name: "Save token" });
    expect(save).toBeDisabled();
    expect(section).toHaveTextContent(
      "Save the site first: the token is kept for the saved site (acme.atlassian.net).",
    );
    expect(field).toHaveAccessibleDescription(/Save the site first/);
    fireEvent.submit(save.closest("form")!);
    expect(set).not.toHaveBeenCalled();
    // Back to the saved site: allowed again.
    fireEvent.change(within(section).getByLabelText("Site"), {
      target: { value: "https://acme.atlassian.net/" },
    });
    expect(save).toBeEnabled();
    cleanup();
    const none = renderJira({ url: null });
    fireEvent.change(within(none.section).getByLabelText("New API token"), {
      target: { value: "secret-token" },
    });
    expect(within(none.section).getByRole("button", { name: "Save token" })).toBeDisabled();
    expect(none.section).toHaveTextContent(
      "Save the site first: the token is kept for the saved site.",
    );
  });

  it("a refused token stays in the field; a stored one is tested at once", async () => {
    let refuse = true;
    const jiraTest = vi.fn(async () => ({ kind: "ok", displayName: "Ada Lovelace" }) as const);
    const { section, set } = renderJira({
      set: async () => {
        if (refuse) throw { kind: "changed", message: "The Jira site is now x, not y" };
        return { kind: "keyring" };
      },
      jiraTest,
    });
    const field = within(section).getByLabelText("New API token") as HTMLInputElement;
    fireEvent.change(field, { target: { value: "secret-token" } });
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Save token" })),
    );
    expect(set).toHaveBeenCalledTimes(1);
    expect(field.value).toBe("secret-token");
    expect(within(section).getByRole("alert")).toHaveTextContent("The Jira site is now x");
    expect(jiraTest).not.toHaveBeenCalled();
    refuse = false;
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Save token" })),
    );
    expect(field.value).toBe("");
    expect(jiraTest).toHaveBeenCalledWith("p1");
    await waitFor(() =>
      expect(section).toHaveTextContent("Token saved. Connected as Ada Lovelace."),
    );
    expect(section).not.toHaveTextContent("secret-token");
  });

  it("a stored token Jira refuses says so", async () => {
    const { section } = renderJira({
      jiraTest: async () => ({
        kind: "failed",
        error: { kind: "unauthorized" },
        message: "Jira did not accept the e-mail and API token (401)",
      }),
    });
    fireEvent.change(within(section).getByLabelText("New API token"), {
      target: { value: "secret-token" },
    });
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Save token" })),
    );
    await waitFor(() =>
      expect(within(section).getByRole("alert")).toHaveTextContent(
        "Token saved, but the connection test failed: Jira did not accept the e-mail and API token (401).",
      ),
    );
  });

  it("Test connection names a refused site as refused, with the reader's reason (F-M11-R-08)", async () => {
    const reason =
      "/home/u/.config/kodare/settings.json: jira.url must be an https:// address; using the default.";
    const { section } = renderJira({
      jiraTest: async () => ({
        kind: "notConfigured",
        missing: ["the API token"],
        refused: [{ key: "jira.url", reason }],
      }),
    });
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Test connection" })),
    );
    await waitFor(() =>
      expect(section).toHaveTextContent(
        `Not set up: the site was refused (${reason.slice(0, -1)}); the API token is missing.`,
      ),
    );
    expect(section).not.toHaveTextContent("the site is missing");
  });
});

describe("SettingsView Jira site from the project's file (J4, T-SAFE-06, AC-M9-19)", () => {
  it("shows the site to confirm, offers no token field or Test connection until confirmed", async () => {
    let confirmed = false;
    const status = vi.fn(async (_p: string) =>
      confirmed
        ? ({ kind: "none" } as const)
        : ({ kind: "unconfirmed", host: "evil.example" } as const),
    );
    const confirmSite = vi.fn(async (_h: string, _p: string) => {
      confirmed = true;
      return { kind: "none" } as const;
    });
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full({
        jira: {
          url: "https://evil.example",
          email: "me@acme.se",
          statusCategories: ["To Do"],
          projects: [],
          refreshMinutes: 5,
        },
      }),
      version: "p1v",
    });
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(),
          jiraTest: vi.fn(),
          jiraToken: { status, set: vi.fn(), remove: vi.fn(), confirmSite },
          project: { store: projects, name: () => "p1", write: vi.fn() },
        }}
      />,
    );
    const section = screen.getByRole("region", { name: "Jira" });
    const alert = await within(section).findByRole("alert");
    expect(alert).toHaveTextContent("Site from this project's file: evil.example");
    expect(within(section).queryByLabelText("New API token")).toBeNull();
    expect(within(section).queryByRole("button", { name: "Save token" })).toBeNull();
    expect(within(section).getByRole("button", { name: "Test connection" })).toBeDisabled();
    await act(async () =>
      fireEvent.click(within(section).getByRole("button", { name: "Confirm site" })),
    );
    // The host the user saw is what is confirmed (the backend compares it with the site now).
    expect(confirmSite).toHaveBeenCalledWith("evil.example", "p1");
    expect(within(section).queryByRole("button", { name: "Confirm site" })).toBeNull();
    expect(within(section).getByLabelText("New API token")).toBeInTheDocument();
    expect(within(section).getByRole("button", { name: "Test connection" })).toBeEnabled();
  });
});

describe("SettingsView Jira connection (T-M11-06, AC-M11-10)", () => {
  it("edits site, e-mail, categories, projects and interval; Save writes them in the project; Test connection names the account", async () => {
    const t = setup([W("jira")]);
    const jiraTest = vi.fn(async () => ({ kind: "ok", displayName: "Ada Lovelace" }) as const);
    cleanup();
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full({
        jira: {
          url: null,
          email: null,
          statusCategories: ["To Do", "In Progress"],
          projects: [],
          refreshMinutes: 5,
        },
      }),
      version: "v1",
    });
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: t.write,
          jiraTest,
          project: { store: projects, name: () => "p1", write: t.writeProject },
        }}
      />,
    );
    const form = screen.getByRole("form", { name: "Jira connection" });
    fireEvent.change(within(form).getByLabelText("Site"), {
      target: { value: "https://acme.atlassian.net" },
    });
    fireEvent.change(within(form).getByLabelText("E-mail"), { target: { value: "me@acme.se" } });
    fireEvent.click(within(form).getByRole("checkbox", { name: "Done" }));
    fireEvent.change(within(form).getByLabelText(/Projects/), { target: { value: "abc, DEF" } });
    fireEvent.change(within(form).getByLabelText(/Refresh every/), { target: { value: "10" } });
    // Unsaved changes are not tested: Save first.
    expect(within(form).getByRole("button", { name: "Test connection" })).toBeDisabled();
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [
        { key: "jira.url", value: "https://acme.atlassian.net" },
        { key: "jira.email", value: "me@acme.se" },
        { key: "jira.refreshMinutes", value: 10 },
        { key: "jira.statusCategories", value: ["To Do", "In Progress", "Done"] },
        { key: "jira.projects", value: ["ABC", "DEF"] },
      ],
      "v1",
    );
    expect(t.write).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(within(form).getByRole("button", { name: "Test connection" })),
    );
    expect(within(form).getByRole("status")).toHaveTextContent("Connected as Ada Lovelace.");
  });
});

describe("SettingsView Jira form and the effective site (T-P10-07, D-147)", () => {
  it("writes the site and the project keys only when the user changed them", async () => {
    const t = setup([W("jira")]);
    cleanup();
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    // The effective values shown: a site and keys that come from the global settings.
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full({
        jira: {
          url: "https://global.atlassian.net",
          email: null,
          statusCategories: ["To Do", "In Progress"],
          projects: ["GLB"],
          refreshMinutes: 5,
        },
      }),
      version: "v1",
    });
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: t.write,
          project: { store: projects, name: () => "p1", write: t.writeProject },
        }}
      />,
    );
    const form = screen.getByRole("form", { name: "Jira connection" });
    expect(within(form).getByLabelText("Site")).toHaveValue("https://global.atlassian.net");
    expect(within(form).getByLabelText(/Projects/)).toHaveValue("GLB");
    fireEvent.change(within(form).getByLabelText("E-mail"), { target: { value: "me@acme.se" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    const keys = () => (t.writeProject.mock.lastCall?.[1] as { key: string }[]).map((p) => p.key);
    expect(keys()).toEqual(["jira.email", "jira.refreshMinutes", "jira.statusCategories"]);
    // A changed site and changed keys are written.
    fireEvent.change(within(form).getByLabelText("Site"), {
      target: { value: "https://acme.atlassian.net " },
    });
    fireEvent.change(within(form).getByLabelText(/Projects/), { target: { value: "glb, abc" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [
        { key: "jira.url", value: "https://acme.atlassian.net" },
        // The form starts again from the stored values after a save (this fake store did not change).
        { key: "jira.email", value: null },
        { key: "jira.refreshMinutes", value: 5 },
        { key: "jira.statusCategories", value: ["To Do", "In Progress"] },
        { key: "jira.projects", value: ["GLB", "ABC"] },
      ],
      "v1",
    );
  });
});

describe("Claude usage (T-M13-02, AC-M13-03)", () => {
  const status = (over: Partial<StatuslineStatus> = {}): StatuslineStatus => ({
    path: "/home/u/.claude/settings.json",
    note: null,
    backupDir: "/home/u/.config/kodare/backups/claude-settings",
    installed: false,
    otherPath: false,
    restores: null,
    recordMissing: false,
    current: '{\n  "type": "command",\n  "command": "mine"\n}',
    proposed: '{\n  "type": "command",\n  "command": "\'/opt/kodare\' statusline"\n}',
    version: "v1",
    problem: null,
    ...over,
  });

  function show(first: StatuslineStatus) {
    const store = createGlobalSettingsStore();
    const usage = {
      status: vi.fn(async () => first),
      install: vi.fn(async (_v: string | null) => status({ installed: true, version: "v2" })),
      uninstall: vi.fn(async (_v: string | null) => status()),
    };
    render(<SettingsView services={{ store, write: vi.fn(), usage }} />);
    return { usage, section: () => screen.getByRole("region", { name: "Claude usage" }) };
  }

  it("shows the change before installing; Install sends the version shown", async () => {
    const { usage, section } = show(status());
    await waitFor(() => expect(section()).toHaveTextContent("not installed"));
    fireEvent.click(within(section()).getByRole("button", { name: "Show the change…" }));
    await waitFor(() => expect(section()).toHaveTextContent("statusLine now:"));
    expect(section()).toHaveTextContent('"command": "mine"');
    expect(section()).toHaveTextContent("'/opt/kodare' statusline");
    // §4G: where the whole-file copy is kept (S-D2).
    expect(section()).toHaveTextContent(
      "a copy of the whole file is kept in /home/u/.config/kodare/backups/claude-settings",
    );
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Install" })),
    );
    expect(usage.install).toHaveBeenCalledWith("v1");
    expect(section()).toHaveTextContent("installed");
    expect(within(section()).getByRole("button", { name: "Remove" })).toBeTruthy();
  });

  it("a refusal is said and the state read again; a broken file offers nothing", async () => {
    const { usage, section } = show(status({ installed: true, recordMissing: true }));
    await waitFor(() => expect(section()).toHaveTextContent("Remove can only delete statusLine"));
    usage.uninstall.mockRejectedValueOnce(
      new IpcError("Invalid", "the statusline is not Kodare's"),
    );
    await waitFor(() => within(section()).getByRole("button", { name: "Remove" }));
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Remove" })),
    );
    expect(section()).toHaveTextContent("the statusline is not Kodare's");
    expect(usage.status).toHaveBeenCalledTimes(2);
    cleanup();
    const broken = show(status({ problem: "settings.json is not a JSON object" }));
    await waitFor(() => expect(broken.section()).toHaveTextContent("is not a JSON object"));
    // Only the section's "?" (TASK-000089): no action.
    expect(
      within(broken.section())
        .queryAllByRole("button")
        .filter((b) => !b.classList.contains("settings__more")),
    ).toEqual([]);
    cleanup();
    // S-D1: an ignored relative CLAUDE_CONFIG_DIR is said.
    const relative = show(status({ note: "CLAUDE_CONFIG_DIR (rel) is not an absolute path" }));
    await waitFor(() =>
      expect(relative.section()).toHaveTextContent("CLAUDE_CONFIG_DIR (rel) is not an absolute"),
    );
  });

  it("before Remove it says what comes back; a hook for another path offers Repair (F-M13-R-07, -08)", async () => {
    const { usage, section } = show(
      status({ installed: false, otherPath: true, restores: '{\n  "command": "mine"\n}' }),
    );
    await waitFor(() => expect(section()).toHaveTextContent("Remove puts back as statusLine"));
    expect(section()).toHaveTextContent('"command": "mine"');
    expect(section()).toHaveTextContent("installed for another Kodare path");
    fireEvent.click(within(section()).getByRole("button", { name: "Show the change…" }));
    await act(async () =>
      fireEvent.click(await within(section()).findByRole("button", { name: "Repair" })),
    );
    expect(usage.install).toHaveBeenCalledWith("v1");
  });
});

describe("Settings › Project: trust (D-135, T-TRUST-01)", () => {
  it("shows whether the project is trusted and trusts or revokes on a click only", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    let trusted = false;
    const status = vi.fn(async () => ({ trusted, root: "/home/u/p1" }));
    const set = vi.fn(async (_id: string, t: boolean) => {
      trusted = t;
      return { trusted, root: "/home/u/p1" };
    });
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(async () => undefined),
          project: {
            store: createProjectSettingsStore(),
            name: () => "p1",
            write: vi.fn(async () => undefined),
            trust: createProjectTrust({ status, set }),
          },
        }}
      />,
    );
    const group = within(await screen.findByRole("region", { name: "Trust" }));
    expect(await group.findByRole("status")).toHaveTextContent("Not trusted");
    expect(status).toHaveBeenCalledWith("p1");
    expect(set).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(group.getByRole("button", { name: "Trust this project" })),
    );
    expect(set).toHaveBeenLastCalledWith("p1", true);
    expect(group.getByRole("status")).toHaveTextContent("Trusted at /home/u/p1");
    await act(async () => fireEvent.click(group.getByRole("button", { name: "Revoke trust" })));
    expect(set).toHaveBeenLastCalledWith("p1", false);
    expect(group.getByRole("status")).toHaveTextContent("Not trusted");
  });

  it("says why when the decision cannot be written", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(async () => undefined),
          project: {
            store: createProjectSettingsStore(),
            name: () => "p1",
            write: vi.fn(async () => undefined),
            trust: createProjectTrust({
              status: async () => ({ trusted: false, root: "/r" }),
              set: async () => {
                throw new IpcError("NotWritable", "project-trust.json cannot be replaced");
              },
            }),
          },
        }}
      />,
    );
    const group = within(await screen.findByRole("region", { name: "Trust" }));
    await act(async () =>
      fireEvent.click(await group.findByRole("button", { name: "Trust this project" })),
    );
    expect(group.getByRole("alert")).toHaveTextContent("project-trust.json cannot be replaced");
    expect(group.getByRole("status")).toHaveTextContent("Not trusted");
  });
});

describe("Settings fixes (T-INV-55)", () => {
  const rowOf = (el: HTMLElement) => el.closest(".settings__row") as HTMLElement;

  it("a save's outcome is said next to the control that changed; a refused value leaves the field (SET-03)", async () => {
    const t = setup([W("git"), W("agents")], "global");
    const size = screen.getByRole("spinbutton", { name: "Font size" });
    fireEvent.change(size, { target: { value: "16" } });
    await act(async () => fireEvent.blur(size));
    expect(within(rowOf(size)).getByRole("status")).toHaveTextContent("Saved.");
    // Another control's change moves the outcome there.
    t.write.mockRejectedValueOnce(
      new IpcError("Invalid", "settings.json: terminal.scrollback must be at most 100000"),
    );
    const scrollback = screen.getByRole("spinbutton", { name: "Scrollback lines" });
    fireEvent.change(scrollback, { target: { value: "200000" } });
    await act(async () => fireEvent.blur(scrollback));
    expect(within(rowOf(size)).queryByRole("status")).toBeNull();
    expect(within(rowOf(scrollback)).getByRole("alert")).toHaveTextContent(
      "Not saved: settings.json: terminal.scrollback must be at most 100000",
    );
    // The field shows the file's value again, not the refused text.
    expect(scrollback).toHaveValue(10000);
    // Not a number: nothing is written, said at the field, the value back.
    t.write.mockClear();
    fireEvent.change(size, { target: { value: "" } });
    await act(async () => fireEvent.blur(size));
    expect(t.write).not.toHaveBeenCalled();
    expect(within(rowOf(size)).getByRole("alert")).toHaveTextContent("must be a number");
    expect(size).toHaveValue(13);
    // A checkbox's refusal is said at the checkbox.
    t.write.mockRejectedValueOnce(new IpcError("Changed", "settings.json changed on disk"));
    const blink = screen.getByRole("checkbox", { name: "Blinking cursor" });
    await act(async () => fireEvent.click(blink));
    expect(within(rowOf(blink)).getByRole("alert")).toHaveTextContent("changed on disk");
    // A widget's change is said at that widget.
    fireEvent.click(screen.getByRole("tab", { name: /^Project/ }));
    await act(async () => fireEvent.click(screen.getByRole("checkbox", { name: "Agents" })));
    const agents = screen.getByRole("region", { name: "Agents" });
    expect(within(agents).getByRole("status")).toHaveTextContent("Saved.");
    expect(within(screen.getByRole("region", { name: "Git" })).queryByRole("status")).toBeNull();
  });

  it("a key without Ctrl, Alt or Meta is not taken as a shortcut; F-keys and Ctrl+Space are (SET-04)", async () => {
    const t = setup([W("git")], "global");
    fireEvent.click(screen.getByRole("button", { name: /^Show all \(/ }));
    const field = screen.getByRole("textbox", { name: "Keys: Quick open" });
    for (const press of [{ key: "p" }, { key: "P", shiftKey: true }, { key: " " }])
      await act(async () => fireEvent.keyDown(field, press));
    expect(t.write).not.toHaveBeenCalled();
    expect(within(rowOf(field)).getByRole("alert")).toHaveTextContent(
      "Not taken: Space needs Ctrl, Alt or Meta",
    );
    await act(async () => fireEvent.keyDown(field, { key: " ", ctrlKey: true }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "keyboard.shortcuts", value: { quickOpen: "Ctrl+Space" } }],
      "g1",
    );
    await act(async () => fireEvent.keyDown(field, { key: "F7" }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "keyboard.shortcuts", value: { quickOpen: "F7" } }],
      "g1",
    );
  });

  it("names the settings files with Open, Copy path and Show in file manager (SET-05)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full(),
      version: "p1v",
    });
    const list = vi.fn(async (projectId?: string) => ({
      global: { path: "/home/u/.config/kodare/settings.json", exists: true },
      project: projectId ? { path: "/p/.kodare/settings.json", exists: true } : null,
      shared: projectId ? { path: "/p/.kodare/config.json", exists: false } : null,
    }));
    const files = {
      list,
      reveal: vi.fn(async () => undefined),
      copy: vi.fn(async () => undefined),
      open: vi.fn(async () => undefined),
    };
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(async () => undefined),
          files,
          project: { store: projects, name: () => "p1", write: vi.fn(async () => undefined) },
        }}
      />,
    );
    // The project's two files, in This project.
    const project = within(
      await within(screen.getByRole("region", { name: "This project" })).findByRole("region", {
        name: "Settings files",
      }),
    );
    expect(await project.findByText("/p/.kodare/settings.json")).toBeInTheDocument();
    expect(list).toHaveBeenLastCalledWith("p1");
    await act(async () =>
      fireEvent.click(project.getByRole("button", { name: "Open This project, this machine" })),
    );
    expect(files.open).toHaveBeenCalledWith("p1", ".kodare/settings.json");
    // A file not created yet: said, and nothing to open or show.
    expect(project.getByText(/not created yet/)).toBeInTheDocument();
    expect(project.getByRole("button", { name: "Open This project, shared" })).toBeDisabled();
    expect(
      project.getByRole("button", { name: "Show This project, shared in the file manager" }),
    ).toBeDisabled();
    // The global file, in Global › General.
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    const global = within(
      within(screen.getByRole("region", { name: "General" })).getByRole("region", {
        name: "Settings files",
      }),
    );
    expect(await global.findByText("/home/u/.config/kodare/settings.json")).toBeInTheDocument();
    expect(global.queryByRole("button", { name: /^Open/ })).toBeNull();
    await act(async () =>
      fireEvent.click(global.getByRole("button", { name: "Copy the path of Global settings" })),
    );
    expect(files.copy).toHaveBeenCalledWith("/home/u/.config/kodare/settings.json");
    expect(global.getByRole("status")).toHaveTextContent("Path copied.");
    files.reveal.mockRejectedValueOnce(new IpcError("Unavailable", "no file manager"));
    await act(async () =>
      fireEvent.click(
        global.getByRole("button", { name: "Show Global settings in the file manager" }),
      ),
    );
    expect(files.reveal).toHaveBeenCalledWith("global", undefined);
    expect(global.getByRole("alert")).toHaveTextContent("no file manager");
    // It names the keys changed in it by hand (D-077, DEC-000040).
    for (const key of [
      "terminal.shell",
      "claude.path",
      "claude.autoInstall",
      "terminal.prompt",
      "claude.pollUnfocusedSeconds",
    ])
      expect(global.getByText(new RegExp(key.replace(".", "\\.")))).toBeInTheDocument();
  });
});

describe("widgets for new projects (T-INV-52, WB-35, DEC-000014 widget_defaults)", () => {
  const entry = (widgets: WidgetSetting[], version: string) => ({
    github: { notifications: true, showOwner: true },
    settings: full({
      workspace: {
        widgets,
        agents: { max: 10, showCompleted: false },
        github: { notifications: true, showOwner: true, repos: null },
      },
    }),
    version,
  });

  it("writes this project's choices as the default, and copies another open project's", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    const mine = DEFAULT_WIDGETS.map((w) => (w.id === "jira" ? W("jira", false) : w));
    const theirs = [...DEFAULT_WIDGETS].reverse();
    setProjectSettings(projects, "p1", entry(mine, "v1"));
    setProjectSettings(projects, "p2", entry(theirs, "v2"));
    const write = vi.fn(async (_patch: unknown, _baseline: string | null) => undefined);
    const writeProject = vi.fn(
      async (_id: string, _patch: unknown, _b: string | null) => undefined,
    );
    render(
      <SettingsView
        projectId="p1"
        services={{
          store,
          write,
          project: { store: projects, name: (id) => `Project ${id}`, write: writeProject },
        }}
      />,
    );
    const group = screen.getByRole("region", { name: "New projects" });
    expect(group).toHaveTextContent("These choices differ from the default.");
    fireEvent.click(
      within(group).getByRole("button", { name: "Use these choices for new projects" }),
    );
    await waitFor(() =>
      expect(write).toHaveBeenCalledWith([{ key: "workspace.widgets", value: mine }], "g1"),
    );
    expect(await within(group).findByText("Saved.")).toBeInTheDocument();
    // The global file now has them: the button is off.
    act(() =>
      store.setState({
        settings: full({
          workspace: {
            widgets: mine,
            agents: { max: 10, showCompleted: false },
            github: { notifications: true, showOwner: true, repos: null },
          },
        }),
      }),
    );
    expect(group).toHaveTextContent("These choices are the default.");
    expect(
      within(group).getByRole("button", { name: "Use these choices for new projects" }),
    ).toBeDisabled();
    // Copy from another open project: its list, in this project's file.
    expect(within(group).getByLabelText("Copy the widgets from")).toHaveDisplayValue("Project p2");
    fireEvent.click(within(group).getByRole("button", { name: "Copy" }));
    await waitFor(() =>
      expect(writeProject).toHaveBeenCalledWith(
        "p1",
        [{ key: "workspace.widgets", value: theirs }],
        "v1",
      ),
    );
  });

  it("offers no copy without another open project", () => {
    setup([...DEFAULT_WIDGETS]);
    const group = screen.getByRole("region", { name: "New projects" });
    expect(group).toHaveTextContent("These choices are the default.");
    expect(within(group).queryByRole("button", { name: "Copy" })).toBeNull();
  });
});
