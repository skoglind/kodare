// T-M9-06 — the Settings view's Widgets section (AC-M9-16); per project since D-109..D-111.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, StatuslineStatus, WidgetSetting } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createGlobalSettingsStore, DEFAULT_WIDGETS } from "../../state/settingsStore";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import { createKodareMdDrafts } from "../../state/kodareMdDrafts";
import { createProjectTrust } from "../../state/projectTrust";
import { SettingsView } from "./SettingsView";

/** Complete settings with `patch` over the defaults. */
const full = (patch: Partial<EffectiveSettings> = {}): EffectiveSettings => ({
  terminal: { fontSize: 13, scrollback: 10000, shell: null, prompt: "> " },
  explorer: { exclude: ["target"], showExcluded: false },
  search: { includeIgnored: false },
  aiWorkspace: { defaultDirectory: "workspace", projectDirectory: null },
  integration: { autoInstall: false },
  claude: {
    autoStart: true,
    autoInstall: false,
    path: null,
    resumeFromWorklog: true,
    pollSeconds: 15,
    pollUnfocusedSeconds: 60,
  },
  workspace: {
    widgets: [...DEFAULT_WIDGETS],
    agents: { max: 10, showCompleted: false },
    github: { notifications: true, showOwner: true },
  },
  jira: {
    url: "https://acme.atlassian.net",
    email: null,
    statusCategories: ["To Do", "In Progress"],
    projects: [],
    refreshMinutes: 5,
  },
  keyboard: { shortcuts: {} },
  documents: { keepDrafts: false },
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
          github: { notifications: true, showOwner: true },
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
  it("edits the project's KODARE.md: created when missing, written against the version read (D-107)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const baseline = { mtimeNs: "1", size: 2, sha256: "a" };
    const read = vi.fn(async () => null as { text: string; baseline: typeof baseline } | null);
    const write = vi.fn(async () => ({ kind: "saved" as const, baseline }));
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
            kodareMd: createKodareMdDrafts({ read, write }),
          },
        }}
      />,
    );
    const group = within(await screen.findByRole("region", { name: "This project" }));
    const text = await group.findByRole("textbox", { name: "KODARE.md" });
    expect(read).toHaveBeenCalledWith("p1");
    expect(group.getByText(/Save creates it/)).toBeInTheDocument();
    const save = group.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    fireEvent.change(text, { target: { value: "# Rules" } });
    await act(async () => fireEvent.click(save));
    expect(write).toHaveBeenLastCalledWith("p1", "# Rules", null);
    expect(group.getByRole("status")).toHaveTextContent("Saved.");
    // The next save is against the written version; a conflict keeps the text and says so.
    write.mockResolvedValueOnce({ kind: "conflict", current: null } as never);
    fireEvent.change(text, { target: { value: "# Rules 2" } });
    await act(async () => fireEvent.click(save));
    expect(write).toHaveBeenLastCalledWith("p1", "# Rules 2", baseline);
    expect(group.getByRole("alert")).toHaveTextContent("changed on disk");
    expect(text).toHaveValue("# Rules 2");
    // Reload reads the file again.
    read.mockResolvedValueOnce({ text: "from disk", baseline });
    await act(async () => fireEvent.click(group.getByRole("button", { name: "Reload" })));
    expect(await group.findByRole("textbox", { name: "KODARE.md" })).toHaveValue("from disk");
  });

  it("an edited KODARE.md text survives a tab switch and Settings being closed; a clean one is read again (RV-03)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const baseline = { mtimeNs: "1", size: 5, sha256: "a" };
    const read = vi.fn(async () => ({ text: "rules", baseline }));
    const write = vi.fn(async () => ({ kind: "saved" as const, baseline }));
    const drafts = createKodareMdDrafts({ read, write });
    const view = () => (
      <SettingsView
        projectId="p1"
        services={{
          store,
          write: vi.fn(async () => undefined),
          project: {
            store: createProjectSettingsStore(),
            name: () => "Kodare",
            write: vi.fn(async () => undefined),
            kodareMd: drafts,
          },
        }}
      />
    );
    const { unmount } = render(view());
    const text = () => screen.findByRole("textbox", { name: "KODARE.md" });
    expect(await text()).toHaveValue("rules");
    // Shown again while clean: read again (the file as it is).
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    fireEvent.click(screen.getByRole("tab", { name: /^Project/ }));
    expect(await text()).toHaveValue("rules");
    expect(read).toHaveBeenCalledTimes(2);
    fireEvent.change(await text(), { target: { value: "rules, edited" } });
    // A tab switch keeps the edited text, unread.
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    expect(screen.queryByRole("textbox", { name: "KODARE.md" })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: /^Project/ }));
    expect(await text()).toHaveValue("rules, edited");
    expect(screen.getByText("Not saved.")).toBeInTheDocument();
    // Closing Settings and opening it again keeps it too.
    unmount();
    render(view());
    expect(await text()).toHaveValue("rules, edited");
    expect(read).toHaveBeenCalledTimes(2);
    expect(write).not.toHaveBeenCalled();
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
    expect(section).toHaveTextContent("Saved in the project.");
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
    const section = screen.getByRole("region", { name: "Search" });
    const box = within(section).getByRole("checkbox", { name: "Include Git-ignored files" });
    expect(box).not.toBeChecked();
    await act(async () => fireEvent.click(box));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "search.includeIgnored", value: true }],
      "p1v",
    );
    expect(write).not.toHaveBeenCalled();
    expect(section).toHaveTextContent("Saved in the project.");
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
        github: { notifications: true, showOwner: true },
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
    expect(screen.getAllByText(/also used for: Show or hide Documents/)).toHaveLength(1);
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
    expect(general.getByRole("region", { name: "Files" })).toBeInTheDocument();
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
    const patterns = screen.getByRole("textbox", { name: "Excluded patterns" });
    fireEvent.change(patterns, { target: { value: "target\n node_modules \n\n" } });
    await act(async () => fireEvent.blur(patterns));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "explorer.exclude", value: ["target", "node_modules"] }],
      "g1",
    );
    // The prompt is a text (D-106); emptied, the shell's own.
    const prompt = screen.getByRole("textbox", { name: "Prompt" });
    expect(prompt).toHaveValue("> ");
    fireEvent.change(prompt, { target: { value: "" } });
    await act(async () => fireEvent.blur(prompt));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "terminal.prompt", value: "" }], "g1");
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
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not save aiWorkspace.defaultDirectory: aiWorkspace.defaultDirectory must not contain control characters",
    );
    // Keys that run programs are shown, not editable.
    expect(screen.getByRole("region", { name: "Terminals" })).toHaveTextContent("login shell");
    expect(screen.queryByRole("textbox", { name: "Shell" })).toBeNull();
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
    await act(async () => fireEvent.click(within(section).getByRole("button", { name: "Test" })));
    expect(within(section).getByRole("alert")).toHaveTextContent("exited with code 2");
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
    expect(within(broken.section()).queryByRole("button")).toBeNull();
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
