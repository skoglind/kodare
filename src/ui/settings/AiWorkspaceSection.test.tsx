// T-M5-08 — the AI workspace section in Settings › Project (AC-M5-12; AC-M5-05 and AC-M5-09 (E) end to end): every
// state and owner outcome renders its text and only the allowed actions, the actions call their service with the path
// shown and the section follows the new status, Initialize shows its report, a previous location is shown until
// dismissed.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiwsInitReport, AiwsStatus, EffectiveSettings } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import type { AiwsServices } from "../../session/aiwsActions";
import { createProjectSettingsStore } from "../../state/projectSettingsStore";
import { DEFAULT_WIDGETS } from "../../state/settingsStore";
import { AiWorkspaceSection } from "./AiWorkspaceSection";

afterEach(cleanup);

const settings = {
  aiWorkspace: { defaultDirectory: "workspace", projectDirectory: "/home/u/ai/proj" },
  workspace: { widgets: [...DEFAULT_WIDGETS] },
} as unknown as EffectiveSettings;

const status = (patch: Partial<AiwsStatus> = {}): AiwsStatus => ({
  configured: "/home/u/ai/proj",
  source: "project",
  path: "/home/u/ai/proj",
  wirePath: null,
  homePath: null,
  insideRoot: false,
  state: "ok",
  needsConfirmation: true,
  caution: null,
  owner: { kind: "self" },
  previous: null,
  heldBy: null,
  ...patch,
});

const report: AiwsInitReport = {
  root: "aiWorkspace",
  createdDirs: ["project", "planning"],
  createdFiles: ["README.md"],
  existing: ["worklog/worklog.md"],
  userFiles: [{ path: "quality", reason: "notAFolder" }],
  newerAvailable: [{ path: "worklog/README.md", onDisk: 1, bundled: 2 }],
};

function setup(initial: AiwsStatus) {
  const listeners = new Set<(s: AiwsStatus) => void>();
  let current = initial;
  const emit = (next: AiwsStatus) => {
    current = next;
    act(() => listeners.forEach((l) => l(next)));
  };
  const aiws: AiwsServices = {
    current: () => current,
    subscribe: (_id, l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    create: vi.fn(async () => emit(status())),
    takeOwnership: vi.fn(async () => emit(status())),
    initialize: vi.fn(async () => report),
    dismissPrevious: vi.fn(async () => emit({ ...current, previous: null })),
    refresh: vi.fn(async () => undefined),
    openSettings: vi.fn(),
    showInFiles: vi.fn(),
  };
  const write = vi.fn(async () => undefined);
  const onState = vi.fn();
  render(
    <AiWorkspaceSection
      projectId="p1"
      services={{ store: createProjectSettingsStore(), name: () => "p1", write, aiws }}
      settings={settings}
      onState={onState}
    />,
  );
  const section = () => screen.getByRole("region", { name: "AI workspace" });
  const buttons = () =>
    within(section())
      .queryAllByRole("button")
      // The actions, not the Folder row's "?" (TASK-000089).
      .filter((b) => !b.classList.contains("settings__more"))
      .map((b) => b.textContent);
  return { aiws, emit, section, buttons, write };
}

describe("the AI workspace section", () => {
  it("shows the effective path, its source and its state; ok offers Initialize and Show in Files", () => {
    const { section, buttons } = setup(status());
    expect(within(section()).getByRole("textbox", { name: "Folder" })).toHaveValue(
      "/home/u/ai/proj",
    );
    expect(section()).toHaveTextContent("Relative to the project");
    expect(section()).toHaveTextContent("/home/u/ai/proj (outside the project)");
    expect(section()).toHaveTextContent("this project's settings: /home/u/ai/proj");
    expect(within(section()).getByRole("status")).toHaveTextContent("Ready");
    expect(buttons()).toEqual(["Initialize structure", "Show in Files"]);
  });

  it("inside the project the path is shown relative to it, with the source", () => {
    const { section } = setup(
      status({
        configured: "workspace",
        source: "builtin",
        path: "/home/u/proj/workspace",
        wirePath: "workspace",
        insideRoot: true,
      }),
    );
    expect(section()).toHaveTextContent("workspace (in the project)");
    expect(section()).toHaveTextContent("Kodare's default: workspace");
  });

  it.each([
    ["missing", "Missing", ["Create folder"]],
    ["unconfirmed", "Not confirmed", []],
    ["notADirectory", "Not a folder", ["Check again"]],
    ["inaccessible", "No access", ["Check again"]],
    ["notWritable", "Read-only", ["Show in Files"]],
  ] as const)("state %s: its text and only its actions", (state, label, actions) => {
    const { section, buttons } = setup(status({ state, owner: null }));
    expect(within(section()).getByRole("status")).toHaveTextContent(label);
    expect(buttons()).toEqual(actions);
    if (state === "unconfirmed") expect(section()).toHaveTextContent("once you trust this project");
  });

  it("a refused folder (D-143): the reason as a line of the facts in the danger colour, only Check again", () => {
    const { section, buttons } = setup(
      status({
        configured: "~/.ssh",
        path: "/home/u/.ssh",
        state: "refused",
        owner: null,
        caution: "it holds your SSH keys (~/.ssh); Kodare does not use it as an AI workspace",
      }),
    );
    expect(within(section()).getByRole("status")).toHaveTextContent("Refused");
    const line = within(section()).getByLabelText(
      "Kodare does not use this folder as an AI workspace",
    );
    expect(line).toHaveClass("settings__aiws-note--error");
    expect(line).toHaveTextContent("It holds your SSH keys");
    // TASK-000089: a settings line, no card.
    expect(section().querySelector(".dialog-card")).toBeNull();
    expect(buttons()).toEqual(["Check again"]);
  });

  it("a sensitive folder that is used (D-143): a warning line, the actions as for ok", () => {
    const { section, buttons } = setup(
      status({
        path: "/home/u/.config/ai",
        caution: "it is a hidden folder in your home folder",
      }),
    );
    const line = within(section()).getByLabelText("This AI workspace is a sensitive folder");
    expect(line).toHaveClass("settings__aiws-note--warning");
    expect(line).toHaveTextContent(
      "It is a hidden folder in your home folder. Choose another folder",
    );
    expect(buttons()).toEqual(["Initialize structure", "Show in Files"]);
  });

  it("Create folder calls Create with the path and follows the new status", async () => {
    const { aiws, section, buttons } = setup(status({ state: "missing", owner: null }));
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Create folder" })),
    );
    expect(aiws.create).toHaveBeenCalledWith("p1", "/home/u/ai/proj");
    expect(within(section()).getByRole("status")).toHaveTextContent("Ready");
    expect(buttons()).toEqual(["Initialize structure", "Show in Files"]);
  });

  it("Initialize structure shows its report", async () => {
    const { aiws, section } = setup(status());
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Initialize structure" })),
    );
    expect(aiws.initialize).toHaveBeenCalledWith("p1", "/home/u/ai/proj");
    const r = within(section()).getByRole("region", { name: "Initialize structure report" });
    expect(r).toHaveTextContent("Created:project/planning/README.md");
    expect(r).toHaveTextContent("Already there:worklog/worklog.md");
    expect(r).toHaveTextContent("Your files, left unchanged:quality (not a folder");
    expect(r).toHaveTextContent("worklog/README.md (version 1 on disk, 2 in Kodare)");
  });

  it("another project's record: a warning naming it, Take ownership after a confirmation", async () => {
    const other = { kind: "other", projectId: "q", projectRoot: "/w/q", name: "q" } as const;
    const { aiws, section, buttons } = setup(status({ owner: other }));
    expect(section()).toHaveTextContent("Its owner record names the project q (/w/q)");
    expect(buttons()).toEqual(["Take ownership…", "Show in Files"]);
    fireEvent.click(within(section()).getByRole("button", { name: "Take ownership…" }));
    // A modal question (TASK-000085).
    const confirm = screen.getByRole("alertdialog", { name: "Take ownership" });
    expect(confirm).toHaveTextContent("Take ownership of /home/u/ai/proj?");
    expect(confirm).toHaveTextContent("q will then be refused there");
    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    expect(aiws.takeOwnership).not.toHaveBeenCalled();
    fireEvent.click(within(section()).getByRole("button", { name: "Take ownership…" }));
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("alertdialog", { name: "Take ownership" })).getByRole("button", {
          name: "Take ownership",
        }),
      ),
    );
    expect(aiws.takeOwnership).toHaveBeenCalledWith("p1", "/home/u/ai/proj");
    expect(section()).not.toHaveTextContent("owner record names");
  });

  it("an unreadable record offers Take ownership; a moved one only says where it was", () => {
    const { buttons, section, emit } = setup(
      status({ owner: { kind: "unreadable", reason: "not JSON" } }),
    );
    expect(section()).toHaveTextContent("cannot be used (not JSON)");
    expect(buttons()).toContain("Take ownership…");
    emit(status({ owner: { kind: "moved", previousRoot: "/old/proj" } }));
    expect(section()).toHaveTextContent("used it at /old/proj before");
    expect(buttons()).toEqual(["Initialize structure", "Show in Files"]);
  });

  it("a lock held by another open project: named, no Take ownership, only Check again (H9)", async () => {
    const other = { kind: "other", projectId: "q", projectRoot: "/w/q", name: "q" } as const;
    const heldBy = { projectRoot: "/w/q", name: "q", pid: 42, thisProject: false };
    const { aiws, section, buttons } = setup(status({ owner: other, heldBy }));
    expect(section()).toHaveTextContent("In use by the project q (/w/q)");
    expect(section()).toHaveTextContent("until that project is closed there");
    expect(buttons()).toEqual(["Check again", "Show in Files"]);
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Check again" })),
    );
    expect(aiws.refresh).toHaveBeenCalledWith("p1");
  });

  it("a refusal is shown", async () => {
    const { aiws, section } = setup(status({ state: "missing", owner: null }));
    vi.mocked(aiws.create).mockRejectedValueOnce(
      new IpcError("Changed", "The AI workspace is now /x"),
    );
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Create folder" })),
    );
    expect(within(section()).getByRole("alert")).toHaveTextContent("The AI workspace is now /x");
  });

  it("after a path change both locations are shown until Dismiss (AC-M5-05)", async () => {
    const { aiws, section } = setup(
      status({ previous: { path: "/home/u/old-ai", state: "ok", entries: 3 } }),
    );
    const changed = within(section()).getByRole("group", { name: "Location changed" });
    expect(changed).toHaveTextContent(
      "Previous location: /home/u/old-ai (still holds 3 entries; nothing was moved)",
    );
    expect(changed).toHaveTextContent("New location: /home/u/ai/proj");
    await act(async () =>
      fireEvent.click(within(changed).getByRole("button", { name: "Dismiss" })),
    );
    expect(aiws.dismissPrevious).toHaveBeenCalledWith("p1", "/home/u/old-ai");
    expect(within(section()).queryByRole("group", { name: "Location changed" })).toBeNull();
  });

  it("Show in Files asks the Explorer", () => {
    const { aiws, section } = setup(status());
    fireEvent.click(within(section()).getByRole("button", { name: "Show in Files" }));
    expect(aiws.showInFiles).toHaveBeenCalledWith("p1");
  });

  it("the field still saves the folder (D-111)", async () => {
    const { write, section } = setup(status());
    const field = within(section()).getByRole("textbox", { name: "Folder" });
    fireEvent.change(field, { target: { value: "../ai" } });
    await act(async () => fireEvent.blur(field));
    expect(write).toHaveBeenCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: "../ai" }],
      null,
    );
  });

  it("the window losing focus saves no half-typed folder; Enter saves the typed one (E2E AC-M5-09 E)", async () => {
    const { write, section } = setup(status());
    const field = within(section()).getByRole("textbox", { name: "Folder" });
    field.focus();
    // Emptied to be retyped, then another window takes the focus: the field keeps it (and its draft), nothing is
    // written (an empty value would remove the key, and the retyped one would then go to config.json).
    fireEvent.change(field, { target: { value: "" } });
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      await act(async () => fireEvent.blur(field));
    } finally {
      hasFocus.mockRestore();
    }
    expect(write).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: "notes/ai" } });
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: "notes/ai" }],
      null,
    );
    // A real blur (the focus moved elsewhere in the window) still saves.
    field.focus();
    fireEvent.change(field, { target: { value: "docs/ai" } });
    field.blur();
    await act(async () => undefined);
    expect(write).toHaveBeenLastCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: "docs/ai" }],
      null,
    );
  });
});
