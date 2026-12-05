// TASK-000087 (DEC-000041): the setup guide — the steps in order with Back / Next, the Settings controls in them
// saved at once, the widgets' defaults, the optional Jira step, and closing (Finish, Skip, Escape) recorded as seen.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EffectiveSettings } from "../../ipc/types";
import { createGlobalSettingsStore, DEFAULT_WIDGETS } from "../../state/settingsStore";
import { GUIDE_STEPS, SetupGuide, withWidget, type GuideStep } from "./SetupGuide";

afterEach(cleanup);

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

function setup(start?: GuideStep, settings: EffectiveSettings = full()) {
  const store = createGlobalSettingsStore();
  store.setState({ settings, version: "g1" });
  const write = vi.fn(async (_patch: unknown, _baseline: string | null) => undefined);
  const done = vi.fn(async () => undefined);
  const jiraTokenSet = vi.fn(async () => undefined);
  const onClose = vi.fn();
  const onOpenFolder = vi.fn();
  render(
    <SetupGuide
      services={{ settings: { store, write }, done, jiraTokenSet }}
      onClose={onClose}
      onOpenFolder={onOpenFolder}
      start={start}
    />,
  );
  const dialog = () => screen.getByRole("dialog");
  const title = () => within(dialog()).getByRole("heading", { level: 2 }).textContent;
  const click = (name: string) => fireEvent.click(within(dialog()).getByRole("button", { name }));
  return { write, done, jiraTokenSet, onClose, onOpenFolder, dialog, title, click };
}

describe("SetupGuide", () => {
  it("walks the nine steps with Set up / Next and Back, showing Settings' own controls", () => {
    const { title, click, dialog } = setup();
    expect(title()).toBe("Welcome to Kodare");
    expect(dialog()).toHaveTextContent("1 / 9");
    click("Set up");
    expect(title()).toBe("Claude Code");
    click("Next");
    expect(title()).toBe("Appearance");
    // The Settings control itself.
    expect(within(dialog()).getByRole("combobox", { name: "Theme" })).toBeInTheDocument();
    click("Back");
    expect(title()).toBe("Claude Code");
    for (let i = 0; i < GUIDE_STEPS.length - 2; i++) click("Next");
    expect(title()).toBe("Done");
    expect(dialog()).toHaveTextContent("9 / 9");
  });

  it("a choice is saved at once, as in Settings", async () => {
    const { write, dialog } = setup("appearance");
    await act(async () => {
      fireEvent.change(within(dialog()).getByRole("combobox", { name: "Theme" }), {
        target: { value: "light" },
      });
    });
    expect(write).toHaveBeenCalledWith([{ key: "appearance.theme", value: "light" }], "g1");
  });

  it("the widgets step sets the widgets new projects start with", async () => {
    const { write, dialog } = setup("widgets");
    // Jira's tab starts off (TASK-000109, DEC-000051 `default_tabs`); ticking it writes the default list with it on.
    const jira = within(dialog()).getByRole("checkbox", { name: /^Jira/ });
    expect(jira).not.toBeChecked();
    expect(dialog()).toHaveTextContent("needs a Jira site and an API token");
    expect(dialog()).toHaveTextContent("in its Workspace");
    await act(async () => fireEvent.click(jira));
    expect(write).toHaveBeenCalledWith(
      [{ key: "workspace.widgets", value: withWidget(DEFAULT_WIDGETS, "jira", true) }],
      "g1",
    );
  });

  it("the optional GitHub and Jira step saves the site and the token for its host", async () => {
    const { jiraTokenSet, dialog } = setup("connections");
    expect(dialog()).toHaveTextContent("gh auth login");
    fireEvent.change(within(dialog()).getByLabelText(/API token/), {
      target: { value: "  t0k  " },
    });
    await act(async () =>
      fireEvent.click(within(dialog()).getByRole("button", { name: "Save token" })),
    );
    expect(jiraTokenSet).toHaveBeenCalledWith("t0k", "acme.atlassian.net");
    expect(dialog()).toHaveTextContent("Token saved for acme.atlassian.net.");
  });

  it("Skip the guide, Escape and the last step close it and record it as seen", () => {
    const a = setup("claude");
    a.click("Skip the guide");
    expect(a.done).toHaveBeenCalledTimes(1);
    expect(a.onClose).toHaveBeenCalledTimes(1);
    cleanup();
    const b = setup("terminals");
    fireEvent.keyDown(b.dialog(), { key: "Escape" });
    expect(b.done).toHaveBeenCalledTimes(1);
    cleanup();
    const c = setup("done");
    c.click("Open a folder…");
    expect(c.done).toHaveBeenCalledTimes(1);
    expect(c.onOpenFolder).toHaveBeenCalledTimes(1);
  });

  it("withWidget keeps the order and adds a missing widget at the end", () => {
    expect(withWidget([{ id: "git", visible: true }], "git", false)).toEqual([
      { id: "git", visible: false },
    ]);
    expect(withWidget([{ id: "git", visible: true }], "jira", true)).toEqual([
      { id: "git", visible: true },
      { id: "jira", visible: true },
    ]);
  });
});
