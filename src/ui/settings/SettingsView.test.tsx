// T-M9-06 — the Settings view's Widgets section (AC-M9-16); per project since D-109..D-111.
import { requestSettingsTab, settingsTabRequest } from "./fieldDrafts";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { EffectiveSettings, StatuslineStatus, WidgetSetting } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import { createGlobalSettingsStore, DEFAULT_WIDGETS } from "../../state/settingsStore";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import { createKodareMdDrafts } from "../../state/kodareMdDrafts";
import { fakePlan } from "../../state/kodareMdDrafts.testkit";
import { createProjectTrust } from "../../state/projectTrust";
import { SettingsView } from "./SettingsView";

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
    args: [],
    argsEditable: true,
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

/** The Global tab's subgroups outside Advanced, in order (TASK-000112, DEC-000051). */
const GLOBAL_ORDER = [
  "Appearance",
  "Terminal",
  "Editor and documents",
  "Files",
  "Claude Code",
  "Decisions and tasks",
  "Updates",
  "Keyboard shortcuts",
];

/** The shown headings of `level` (a closed Advanced's are hidden). */
const headings = (level: number) =>
  screen.getAllByRole("heading", { level }).map((h) => h.textContent);

/** Opens the shown tab's Advanced group (TASK-000112) unless it is open already (without a project's project.json the
 * view remembers it while the module lives). */
function openAdvanced() {
  const toggle = screen.getByRole("button", { name: "Advanced" });
  if (toggle.getAttribute("aria-expanded") !== "true") fireEvent.click(toggle);
}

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
      act(() => requestSettingsTab("p1", "global", { id: "settings-claude-general", focus: true }));
      expect(screen.getByRole("tab", { name: "Global" })).toHaveAttribute("aria-selected", "true");
      const heading = screen.getByRole("heading", { name: "Claude Code" });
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
    // A step of Kodare in this project (TASK-000111).
    const card = within(screen.getByRole("region", { name: "Kodare in this project" }));
    const section = within(await screen.findByRole("region", { name: "KODARE.md" }));
    expect(await section.findByText(/KODARE.md does not exist/)).toBeInTheDocument();
    expect(read).toHaveBeenCalledWith("p1");
    // No editor in Settings: the text is Documents' (DEC-000040 `kodare_md`); nothing to open yet.
    expect(section.queryByRole("textbox")).toBeNull();
    expect(section.queryByRole("button", { name: "Open in Documents" })).toBeNull();
    // A new file takes the section at once, without a preview.
    const add = await section.findByRole("button", { name: "Create KODARE.md" });
    await act(async () => fireEvent.click(add));
    await waitFor(() => expect(write).toHaveBeenLastCalledWith("p1", "SECTION\n\n", null));
    expect(await section.findByText(/KODARE.md is up to date/)).toBeInTheDocument();
    // Done: one line; Open in Documents is behind Details.
    fireEvent.click(section.getByRole("button", { name: "Details" }));
    const openButton = section.getByRole("button", { name: "Open in Documents" });
    expect(openButton).toBeEnabled();
    await act(async () => fireEvent.click(openButton));
    expect(open).toHaveBeenCalledWith("p1");
    // The card's Check again reads the file as it is.
    read.mockResolvedValueOnce({ text: "Mine\n", baseline });
    await act(async () => fireEvent.click(card.getByRole("button", { name: "Check again" })));
    expect(await section.findByText(/KODARE.md has no Kodare part/)).toBeInTheDocument();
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

  // TASK-000103 (DEC-000049, settings-review-2-plan §4.4): the indentation is set on both tabs the same way — the global
  // value in Global › Editor and documents, the project's own in Project › Editor with "Default: …" beside it.
  it("the indentation: global in Editor and documents, the project's own in Editor with Default: … (TASK-000103)", async () => {
    const store = createGlobalSettingsStore();
    store.setState({
      settings: full({
        documents: { ...full().documents, indentWith: "spaces", tabWidth: 8 },
      }),
      version: "g1",
    });
    const projects = createProjectSettingsStore();
    const shared = (documents: { indentWith: "tabs" | null; tabWidth: number | null }) =>
      setProjectSettings(projects, "p1", {
        github: { notifications: true, showOwner: true },
        settings: full(),
        version: "p1v",
        shared: {
          sources: {},
          movable: [],
          exclude: [],
          documents,
          gitignore: { state: "shared" },
          layout: null,
        },
      });
    shared({ indentWith: null, tabWidth: null });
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
          project: { store: projects, name: (id) => id, write: writeProject },
        }}
      />,
    );
    const editor = within(screen.getByRole("region", { name: "Editor" }));
    expect(editor.getByText("Default: Spaces")).toBeInTheDocument();
    expect(editor.getByText("Default: 8")).toBeInTheDocument();
    expect(
      (editor.getByRole("combobox", { name: "Indent with in this project" }) as HTMLSelectElement)
        .value,
    ).toBe("spaces");
    expect(editor.queryByRole("button", { name: /use the default/i })).toBeNull();
    await act(async () =>
      fireEvent.change(editor.getByRole("combobox", { name: "Indent with in this project" }), {
        target: { value: "tabs" },
      }),
    );
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "documents.indentWith", value: "tabs" }],
      "p1v",
    );
    expect(write).not.toHaveBeenCalled();
    act(() => shared({ indentWith: "tabs", tabWidth: null }));
    await act(async () =>
      fireEvent.click(editor.getByRole("button", { name: "Indent with: use the default" })),
    );
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "documents.indentWith", value: null }],
      "p1v",
    );
    // The Global tab: the same two values, written to the global file.
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    const documents = within(screen.getByRole("region", { name: "Editor and documents" }));
    const indentWith = documents.getByRole("combobox", {
      name: "Indent with",
    }) as HTMLSelectElement;
    expect(indentWith.value).toBe("spaces");
    expect([...indentWith.options].map((o) => o.text)).toEqual(["Automatic", "Tabs", "Spaces"]);
    await act(async () => fireEvent.change(indentWith, { target: { value: "auto" } }));
    expect(write).toHaveBeenLastCalledWith([{ key: "documents.indentWith", value: "auto" }], "g1");
    expect(documents.getByRole("spinbutton", { name: "Tab width" })).toHaveValue(8);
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
    // DEC-000051: no paragraph at the top of the tab.
    expect(panel()).not.toHaveTextContent("For p1 only");
    expect(screen.queryByText(/Saved as you change them/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Use the global widget settings" })).toBeNull();
    expect(screen.queryByRole("region", { name: "General" })).toBeNull();
    // Which widgets show is chosen in the Workspace (TASK-000109): no show checkbox here.
    expect(screen.queryByRole("checkbox", { name: "Git" })).toBeNull();
    // DEC-000051: how many agents and how often they refresh are changed by hand; finished ones here.
    expect(screen.getByRole("checkbox", { name: "Show finished agents" })).toBeChecked();
    expect(screen.queryByRole("spinbutton", { name: "Agents shown at most" })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: "Agents refresh (seconds)" })).toBeNull();
    // Jira: the whole connection is the project's, written in its file, tested with its site.
    const jiraSection = screen.getByRole("region", { name: "Jira" });
    expect(jiraSection).toHaveTextContent("team.atlassian.net · me@team.se");
    fireEvent.click(within(jiraSection).getByRole("button", { name: "Change: What to show" }));
    const form = screen.getByRole("form", { name: "Jira issues shown" });
    // The refresh interval is hand-edited only (DEC-000051): no row, and Save leaves a set value alone.
    expect(within(form).queryByLabelText(/Refresh every/)).toBeNull();
    fireEvent.change(within(form).getByLabelText(/Projects/), { target: { value: "abc" } });
    await act(async () => fireEvent.click(within(form).getByRole("button", { name: "Save" })));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [
        { key: "jira.statusCategories", value: ["Done"] },
        { key: "jira.projects", value: ["ABC"] },
      ],
      "p1v",
    );
    await act(async () =>
      fireEvent.click(within(jiraSection).getByRole("button", { name: "Test connection" })),
    );
    expect(jiraTest).toHaveBeenCalledWith("p1");
    // GitHub's choices are here.
    expect(screen.getByRole("region", { name: "GitHub" })).toHaveTextContent("Show notifications");
    // The AI workspace folder: Change folder… in Kodare in this project (TASK-000111), against the file as read.
    const aiws = within(screen.getByRole("region", { name: "AI workspace" }));
    fireEvent.click(aiws.getByRole("button", { name: "Change folder…" }));
    const change = screen.getByRole("alertdialog", { name: "Change the AI workspace folder?" });
    const folder = within(change).getByRole("textbox", { name: "New folder" });
    expect(folder).toHaveValue("docs/ai");
    expect(change).toHaveTextContent("or outside it (../ai, ~/ai/project or an absolute path)");
    fireEvent.change(folder, { target: { value: " notes " } });
    await act(async () => fireEvent.click(within(change).getByRole("button", { name: "Switch" })));
    expect(writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: "notes" }],
      "p1v",
    );
    expect(write).not.toHaveBeenCalled();
    // The Global tab: the global subgroups in their order, written in the global file; no widgets.
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    expect(headings(3)).toEqual(["Advanced"]);
    expect(headings(4)).toEqual(GLOBAL_ORDER);
    expect(screen.queryByRole("checkbox", { name: "Git" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Jira set-up" })).toBeNull();
    expect(screen.queryByRole("region", { name: "GitHub" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "AI workspace" })).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: "Agents refresh (seconds)" })).toBeNull();
    expect(screen.queryByText(/For every project/)).toBeNull();
  });

  it("without a project there are no widget settings and no tabs", () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    render(<SettingsView services={{ store, write: vi.fn() }} />);
    expect(screen.queryByRole("tab")).toBeNull();
    expect(screen.queryByRole("region", { name: "GitHub" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Jira" })).toBeNull();
    // DEC-000051: no paragraph pointing elsewhere; the global groups only.
    expect(screen.queryByText(/open Settings in a project/)).toBeNull();
    expect(headings(3)).toEqual(["Advanced"]);
    expect(headings(4)).toEqual(GLOBAL_ORDER);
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

  it("is grouped in the order of TASK-000112: the Project tab's cards, Widgets, Advanced; Global's subgroups, Advanced", () => {
    setup([W("git"), W("agents"), W("jira")]);
    expect(headings(3)).toEqual(["Widgets", "Advanced"]);
    // Files and search: a card of its own (Kodare in this project and Trust need their services).
    expect(screen.getByRole("region", { name: "Files and search" })).toBeInTheDocument();
    const agents = within(screen.getByRole("region", { name: "Agents" }));
    expect(agents.queryByRole("checkbox", { name: "Agents" })).toBeNull();
    expect(agents.getByRole("checkbox", { name: "Show finished agents" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    expect(headings(4)).toEqual(GLOBAL_ORDER);
    // The fonts together under Appearance; telling Claude Code under Claude Code.
    const appearance = within(screen.getByRole("region", { name: "Appearance" }));
    const fonts = within(appearance.getByRole("region", { name: "Fonts" }));
    for (const name of ["Terminal font", "Editor font"])
      expect(fonts.getByRole("textbox", { name })).toBeInTheDocument();
    for (const name of ["Terminal font size", "Editor font size"])
      expect(fonts.getByRole("spinbutton", { name })).toBeInTheDocument();
    const claude = within(screen.getByRole("region", { name: "Claude Code" }));
    expect(
      claude.getByRole("checkbox", { name: "Tell Claude Code when you answer a decision" }),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("region", { name: "Decisions and tasks" })).queryByRole("checkbox"),
    ).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Editor and documents" })).getByRole("checkbox", {
        name: "Keep drafts of unsaved documents for crash recovery",
      }),
    ).toBeInTheDocument();
    // The setup guide is a link in the header, not a settings row.
    expect(screen.getByRole("button", { name: "Setup guide…" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Run the guide…" })).toBeNull();
    // No introduction under the title.
    expect(screen.queryByText(/Global settings \(/)).toBeNull();
  });

  it("Advanced is collapsed until opened and kept per tab in the project's state (TASK-000112)", () => {
    const store = createGlobalSettingsStore();
    store.setState({ settings: full(), version: "g1" });
    const projects = createProjectSettingsStore();
    setProjectSettings(projects, "p1", {
      github: { notifications: true, showOwner: true },
      settings: full(),
      version: "p1v",
    });
    let kept: ("global" | "project")[] = [];
    const advanced = {
      open: vi.fn(() => kept),
      set: vi.fn((_id: string, tab: "global" | "project", open: boolean) => {
        kept = open ? [...kept, tab] : kept.filter((t) => t !== tab);
      }),
    };
    const services = {
      store,
      write: vi.fn(async () => undefined),
      advanced,
      project: { store: projects, name: () => "p1", write: vi.fn(async () => undefined) },
    };
    render(<SettingsView projectId="p1" services={services} />);
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    const toggle = () => screen.getByRole("button", { name: "Advanced" });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("checkbox", { name: "Safe rendering" })).toBeNull();
    expect(screen.getByText(/Safe rendering, the Claude Code CLI/)).toBeInTheDocument();
    fireEvent.click(toggle());
    expect(advanced.set).toHaveBeenLastCalledWith("p1", "global", true);
    expect(screen.getByRole("checkbox", { name: "Safe rendering" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Claude Code CLI" })).toBeInTheDocument();
    // The Project tab's own Advanced stays closed.
    fireEvent.click(screen.getByRole("tab", { name: "Project: p1" }));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("region", { name: "Where each value comes from" })).toBeNull();
    // Opened again, as left.
    cleanup();
    render(<SettingsView projectId="p1" services={services} />);
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle());
    expect(advanced.set).toHaveBeenLastCalledWith("p1", "global", false);
    expect(kept).toEqual([]);
  });

  it("a link to a section inside a closed Advanced opens it and lands there (TASK-000112)", () => {
    const scroll = vi.fn();
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scroll;
    try {
      const store = createGlobalSettingsStore();
      store.setState({ settings: full(), version: "g1" });
      const projects = createProjectSettingsStore();
      setProjectSettings(projects, "p1", {
        github: { notifications: true, showOwner: true },
        settings: full(),
        version: "p1v",
      });
      const set = vi.fn();
      render(
        <SettingsView
          projectId="p1"
          services={{
            store,
            write: vi.fn(async () => undefined),
            advanced: { open: () => [], set },
            project: { store: projects, name: () => "p1", write: vi.fn(async () => undefined) },
          }}
        />,
      );
      // The Agents widget's "Claude Code not found" → Settings › Global › Claude Code CLI (in Advanced).
      act(() => requestSettingsTab("p1", "global", { id: "settings-claude", focus: true }));
      expect(screen.getByRole("button", { name: "Advanced" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
      expect(set).toHaveBeenCalledWith("p1", "global", true);
      expect(screen.getByRole("heading", { name: "Claude Code CLI" })).toHaveFocus();
      expect(scroll).toHaveBeenCalledTimes(1);
      expect(settingsTabRequest.getState().section).toEqual({});
      // A section outside Advanced leaves it as it is: Files and search's "Change…" goes to Global › Files.
      fireEvent.click(screen.getByRole("tab", { name: "Project: p1" }));
      fireEvent.click(
        within(screen.getByRole("region", { name: "Files and search" })).getByRole("button", {
          name: "Change…",
        }),
      );
      expect(screen.getByRole("tab", { name: "Global" })).toHaveAttribute("aria-selected", "true");
      expect(scroll).toHaveBeenCalledTimes(2);
      expect(set).toHaveBeenCalledTimes(1);
    } finally {
      if (original) Element.prototype.scrollIntoView = original;
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("Widgets holds only the widgets' own settings: no show, order or tab controls (TASK-000109, DEC-000051)", () => {
    setup([
      W("decisions"),
      W("tasks"),
      W("git"),
      W("activity"),
      W("agents"),
      W("jira"),
      W("tasksTab"),
    ]);
    const widgets = within(screen.getByRole("region", { name: "Widgets" }));
    expect(widgets.getByText(/Add, remove and move widgets in the Workspace/)).toBeInTheDocument();
    // Only the widgets with settings of their own, in a fixed order (Decisions only with its auto mode service).
    expect(widgets.getAllByRole("heading", { level: 4 }).map((h) => h.textContent!.trim())).toEqual(
      ["GitHub", "Agents", "Jira"],
    );
    expect(
      widgets.queryAllByRole("checkbox", { name: /^(Git|Tasks|Activity|Tasks tab)$/ }),
    ).toEqual([]);
    expect(widgets.queryByRole("button", { name: /^Move / })).toBeNull();
    expect(screen.queryByRole("region", { name: "New projects" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Use these choices for new projects" })).toBeNull();
  });

  it("every writable setting is here and saved as it changes; a refusal is said (AC-M9-03, F14-13)", async () => {
    const t = setup([W("git"), W("agents")]);
    const finished = screen.getByRole("checkbox", { name: "Show finished agents" });
    const was = (finished as HTMLInputElement).checked;
    await act(async () => fireEvent.click(finished));
    expect(t.writeProject).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "workspace.agents.showCompleted", value: !was }],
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
    // TASK-000097: scrolling past the end can be turned off (on by default).
    const pastEnd = screen.getByRole("checkbox", { name: "Scroll past the end" });
    expect(pastEnd).toBeChecked();
    await act(async () => fireEvent.click(pastEnd));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "documents.scrollPastEnd", value: false }],
      "g1",
    );
    // TASK-000096: the Documents window's minimap can be turned off (on by default).
    const minimap = screen.getByRole("checkbox", { name: "Minimap in the Documents window" });
    expect(minimap).toBeChecked();
    await act(async () => fireEvent.click(minimap));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "documents.minimap", value: false }], "g1");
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
    // DEC-000051: so are the focus return, the Agents refresh, the AI workspace default folder and creating KODARE.md
    // and CLAUDE.md at open.
    expect(
      screen.queryByRole("checkbox", { name: "Give the typing focus back to the terminal" }),
    ).toBeNull();
    expect(screen.queryByRole("spinbutton", { name: /Agents refresh/ })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Default folder" })).toBeNull();
    expect(
      screen.queryByRole("checkbox", {
        name: "Create KODARE.md and CLAUDE.md when a project opens",
      }),
    ).toBeNull();
    expect(screen.queryByRole("region", { name: "AI workspace" })).toBeNull();
    // A refusal: said next to the field (SET-03, no key name), and the field shows the file's value again.
    const scrollback = screen.getByRole("spinbutton", { name: "Scrollback lines" });
    const before = (scrollback as HTMLInputElement).value;
    t.write.mockRejectedValueOnce(
      new IpcError("Invalid", "terminal.scrollback must be at most 100000"),
    );
    fireEvent.change(scrollback, { target: { value: "200000" } });
    await act(async () => fireEvent.blur(scrollback));
    const row = scrollback.closest(".settings__row") as HTMLElement;
    expect(within(row).getByRole("alert")).toHaveTextContent(
      "Not saved: terminal.scrollback must be at most 100000",
    );
    expect(scrollback).toHaveValue(Number(before));
    // Keys that run programs are changed by hand (D-077); since DEC-000040 they are not shown here either.
    expect(screen.getByRole("region", { name: "Terminal" })).not.toHaveTextContent("login shell");
    expect(screen.queryByText(/Program, installer/)).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Shell" })).toBeNull();
  });

  it("Claude Code holds the start arguments, written as separate arguments (TASK-000114)", async () => {
    const t = setup([W("git")], "global");
    const field = screen.getByRole("textbox", { name: "Start arguments" });
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "--model opus --permission-mode plan" } });
    await act(async () => fireEvent.blur(field));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "claude.args", value: ["--model", "opus", "--permission-mode", "plan"] }],
      "g1",
    );
    // Hand-edited arguments Settings may not write (D-077): shown read-only.
    act(() =>
      t.store.setState({
        settings: full({
          claude: { ...full().claude, args: ["--mcp-config", "m.json"], argsEditable: false },
        }),
      }),
    );
    expect(screen.getByRole("textbox", { name: "Start arguments" })).toHaveAttribute("readonly");
  });

  it("chooses the theme in Appearance, saved at once (T-THEME-c, D-198)", async () => {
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

  it("turns safe rendering on in Advanced › Rendering and says it needs a restart (T-INV-72)", async () => {
    const t = setup([W("git")], "global");
    // TASK-000112: troubleshooting, in Advanced; Updates is a subgroup of its own.
    expect(
      within(screen.getByRole("region", { name: "Updates" })).getByRole("checkbox", {
        name: "Check for a new version once a day",
      }),
    ).toBeInTheDocument();
    openAdvanced();
    const rendering = screen.getByRole("region", { name: "Rendering" });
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
    // The fonts, under Appearance › Fonts (TASK-000112): empty removes the key (Kodare's monospace font).
    const documents = within(appearance).getByRole("region", { name: "Fonts" });
    expect(
      within(screen.getByRole("region", { name: "Editor and documents" })).queryByRole("textbox", {
        name: "Editor font",
      }),
    ).toBeNull();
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

    const terminals = screen.getByRole("region", { name: "Terminal" });
    const cursor = within(terminals).getByRole("combobox", { name: "Cursor" });
    expect(cursor).toHaveValue("block");
    await act(async () => fireEvent.change(cursor, { target: { value: "bar" } }));
    expect(t.write).toHaveBeenLastCalledWith([{ key: "terminal.cursorStyle", value: "bar" }], "g2");
    await act(async () =>
      fireEvent.click(within(terminals).getByRole("checkbox", { name: "Blinking cursor" })),
    );
    expect(t.write).toHaveBeenLastCalledWith([{ key: "terminal.cursorBlink", value: false }], "g2");
    expect(within(terminals).queryByRole("textbox", { name: /font/i })).toBeNull();
    const font = within(documents).getByRole("textbox", { name: "Terminal font" });
    fireEvent.change(font, { target: { value: '"Fira Code", monospace' } });
    await act(async () => fireEvent.keyDown(font, { key: "Enter" }));
    expect(t.write).toHaveBeenLastCalledWith(
      [{ key: "terminal.fontFamily", value: '"Fira Code", monospace' }],
      "g2",
    );

    const files = screen.getByRole("region", { name: "Editor and documents" });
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
    expect(within(screen.getByRole("region", { name: "Jira" })).getByLabelText("Site")).toHaveValue(
      "https://acme.atlassian.net",
    );
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    openAdvanced();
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
    openAdvanced();
    const section = await screen.findByRole("region", { name: "Claude Code CLI" });
    await screen.findByText("2.1.332");
    expect(section).toHaveTextContent(
      "/home/u/.local/bin/claude ~/.local/bin (official installer)",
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
    openAdvanced();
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
    const size = screen.getByRole("spinbutton", { name: "Terminal font size" });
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
    // A widget setting's change is said at that setting.
    fireEvent.click(screen.getByRole("tab", { name: /^Project/ }));
    const finished = screen.getByRole("checkbox", { name: "Show finished agents" });
    await act(async () => fireEvent.click(finished));
    expect(within(rowOf(finished)).getByRole("status")).toHaveTextContent("Saved.");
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
    // The project's two files, in the Project tab's Advanced (TASK-000112).
    openAdvanced();
    const project = within(
      await within(screen.getByRole("region", { name: "Advanced" })).findByRole("region", {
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
    // The global file, in Global › Advanced: one row, its path shortened in the middle (the whole in the tooltip).
    fireEvent.click(screen.getByRole("tab", { name: "Global" }));
    openAdvanced();
    const global = within(
      within(screen.getByRole("region", { name: "Advanced" })).getByRole("region", {
        name: "Settings file",
      }),
    );
    expect(await global.findByTitle("/home/u/.config/kodare/settings.json")).toHaveTextContent(
      "/home/u/.config/kodare/settings.json",
    );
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
