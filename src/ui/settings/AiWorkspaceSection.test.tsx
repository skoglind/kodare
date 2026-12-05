// T-M5-08, TASK-000111 — the AI workspace, step 1 of Settings › This project › Kodare in this project (AC-M5-12; AC-M5-05
// and AC-M5-09 (E) end to end): every state and owner outcome renders its text and only the allowed actions, the
// actions call their service with the path shown and the step follows the new status, Create folders shows its report,
// a previous location is shown until dismissed; Change folder… says what changes, switches, or offers the rebuild.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiwsInitReport, AiwsStatus, EffectiveSettings } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import type { AiwsServices } from "../../session/aiwsActions";
import { createProjectSettingsStore } from "../../state/projectSettingsStore";
import { DEFAULT_WIDGETS } from "../../state/settingsStore";
import type { IntegrationViewServices } from "../integration/IntegrationSection";
import { KodareCard } from "./KodareCard";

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

function setup(initial: AiwsStatus, integration?: IntegrationViewServices) {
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
  const write = vi.fn(async (_id: string, _patch: unknown, _b: string | null) => undefined);
  render(
    <KodareCard
      projectId="p1"
      services={{
        store: createProjectSettingsStore(),
        name: () => "p1",
        write,
        aiws,
        ...(integration ? { integration } : {}),
      }}
      settings={settings}
    />,
  );
  const section = () => screen.getByRole("region", { name: "AI workspace" });
  /** A done step is one line: its details open with Details. */
  const expand = () => {
    const toggle = within(section()).queryByRole("button", { name: "Details" });
    if (toggle?.getAttribute("aria-expanded") === "false") fireEvent.click(toggle);
  };
  const buttons = () => {
    expand();
    return within(section())
      .queryAllByRole("button")
      .filter((b) => b.textContent !== "Details")
      .map((b) => b.textContent);
  };
  return { aiws, emit, section, buttons, expand, write };
}

describe("the AI workspace step", () => {
  it("ready: one line with the folder; its details show the path, its source and state, Create folders and Show in Files", () => {
    const { section, buttons, expand } = setup(status());
    expect(within(section()).getByRole("status")).toHaveTextContent("/home/u/ai/proj is ready");
    // Done: folded to its line until Details.
    expect(within(section()).queryByRole("button", { name: "Create folders" })).toBeNull();
    expand();
    expect(section()).toHaveTextContent("/home/u/ai/proj (outside the project)");
    expect(section()).toHaveTextContent("this project's settings: /home/u/ai/proj");
    expect(section()).toHaveTextContent("Ready — The folder exists");
    expect(buttons()).toEqual(["Create folders", "Show in Files", "Change folder…"]);
    // No field saved on blur any more (DEC-000051 q11).
    expect(within(section()).queryByRole("textbox")).toBeNull();
  });

  it("inside the project the path is shown relative to it, with the source", () => {
    const { section, expand } = setup(
      status({
        configured: "workspace",
        source: "builtin",
        path: "/home/u/proj/workspace",
        wirePath: "workspace",
        insideRoot: true,
      }),
    );
    expand();
    expect(section()).toHaveTextContent("workspace (in the project)");
    expect(section()).toHaveTextContent("Kodare's default: workspace");
  });

  it.each([
    ["missing", "Missing", "does not exist yet", ["Create folder", "Change folder…"]],
    ["unconfirmed", "Not confirmed", "not confirmed", ["Change folder…"]],
    ["notADirectory", "Not a folder", "is not a folder", ["Check again", "Change folder…"]],
    ["inaccessible", "No access", "cannot be opened", ["Check again", "Change folder…"]],
    ["notWritable", "Read-only", "is read-only", ["Show in Files", "Change folder…"]],
  ] as const)(
    "state %s: its text and only its actions, shown at once",
    (state, label, line, actions) => {
      const { section, buttons } = setup(status({ state, owner: null }));
      expect(within(section()).getByRole("status")).toHaveTextContent(line);
      expect(section()).toHaveTextContent(label);
      expect(within(section()).queryByRole("button", { name: "Details" })).toBeNull();
      expect(buttons()).toEqual(actions);
      if (state === "unconfirmed")
        expect(section()).toHaveTextContent("once you trust this project");
    },
  );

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
    expect(section()).toHaveTextContent("Refused");
    const line = within(section()).getByLabelText(
      "Kodare does not use this folder as an AI workspace",
    );
    expect(line).toHaveClass("settings__aiws-note--error");
    expect(line).toHaveTextContent("It holds your SSH keys");
    expect(line).toHaveTextContent("choose another folder (Change folder…)");
    // TASK-000089: a settings line, no card.
    expect(section().querySelector(".dialog-card")).toBeNull();
    expect(buttons()).toEqual(["Check again", "Change folder…"]);
  });

  it("a sensitive folder that is used (D-143): a warning line, the actions as for ok", () => {
    const { section, buttons, expand } = setup(
      status({
        path: "/home/u/.config/ai",
        caution: "it is a hidden folder in your home folder",
      }),
    );
    expand();
    const line = within(section()).getByLabelText("This AI workspace is a sensitive folder");
    expect(line).toHaveClass("settings__aiws-note--warning");
    expect(line).toHaveTextContent(
      "It is a hidden folder in your home folder. Choose another folder",
    );
    expect(buttons()).toEqual(["Create folders", "Show in Files", "Change folder…"]);
  });

  it("Create folder calls Create with the path and follows the new status", async () => {
    const { aiws, section, buttons } = setup(status({ state: "missing", owner: null }));
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Create folder" })),
    );
    expect(aiws.create).toHaveBeenCalledWith("p1", "/home/u/ai/proj");
    expect(within(section()).getByRole("status")).toHaveTextContent("is ready");
    expect(buttons()).toEqual(["Create folders", "Show in Files", "Change folder…"]);
  });

  it("Create folders shows its report", async () => {
    const { aiws, section, expand } = setup(status());
    expand();
    await act(async () =>
      fireEvent.click(within(section()).getByRole("button", { name: "Create folders" })),
    );
    expect(aiws.initialize).toHaveBeenCalledWith("p1", "/home/u/ai/proj");
    const r = within(section()).getByRole("region", { name: "Create folders report" });
    expect(r).toHaveTextContent("Created:project/planning/README.md");
    expect(r).toHaveTextContent("Already there:worklog/worklog.md");
    expect(r).toHaveTextContent("Your files, left unchanged:quality (not a folder");
    expect(r).toHaveTextContent("worklog/README.md (version 1 on disk, 2 in Kodare)");
  });

  it("another project's record: a warning naming it, Take ownership after a confirmation", async () => {
    const other = { kind: "other", projectId: "q", projectRoot: "/w/q", name: "q" } as const;
    const { aiws, section, buttons } = setup(status({ owner: other }));
    expect(within(section()).getByRole("status")).toHaveTextContent(
      "/home/u/ai/proj is used by another project (q)",
    );
    expect(section()).toHaveTextContent("Its owner record names the project q (/w/q)");
    expect(buttons()).toEqual(["Take ownership…", "Show in Files", "Change folder…"]);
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
    const { buttons, section, emit, expand } = setup(
      status({ owner: { kind: "unreadable", reason: "not JSON" } }),
    );
    expect(section()).toHaveTextContent("cannot be used (not JSON)");
    expect(buttons()).toContain("Take ownership…");
    emit(status({ owner: { kind: "moved", previousRoot: "/old/proj" } }));
    expand();
    expect(section()).toHaveTextContent("used it at /old/proj before");
    expect(buttons()).toEqual(["Create folders", "Show in Files", "Change folder…"]);
  });

  it("a lock held by another open project: named, no Take ownership, only Check again (H9)", async () => {
    const other = { kind: "other", projectId: "q", projectRoot: "/w/q", name: "q" } as const;
    const heldBy = { projectRoot: "/w/q", name: "q", pid: 42, thisProject: false };
    const { aiws, section, buttons } = setup(status({ owner: other, heldBy }));
    expect(section()).toHaveTextContent("In use by the project q (/w/q)");
    expect(section()).toHaveTextContent("until that project is closed there");
    expect(buttons()).toEqual(["Check again", "Show in Files", "Change folder…"]);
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
    // Not folded while the previous location is there to look at.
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
    const { aiws, section, expand } = setup(status());
    expand();
    fireEvent.click(within(section()).getByRole("button", { name: "Show in Files" }));
    expect(aiws.showInFiles).toHaveBeenCalledWith("p1");
  });
});

describe("Change folder… (DEC-000051 q11)", () => {
  const open = (section: () => HTMLElement, expand: () => void) => {
    expand();
    fireEvent.click(within(section()).getByRole("button", { name: "Change folder…" }));
    return screen.getByRole("alertdialog", { name: "Change the AI workspace folder?" });
  };

  it("says that decisions, tasks and the worklog are read from the new folder and nothing is moved; Switch writes it", async () => {
    const { section, expand, write } = setup(status());
    const dialog = open(section, expand);
    const field = within(dialog).getByRole("textbox", { name: "New folder" });
    expect(field).toHaveValue("/home/u/ai/proj");
    // Unchanged: nothing to switch to.
    expect(within(dialog).getByRole("button", { name: "Switch" })).toBeDisabled();
    fireEvent.change(field, { target: { value: " ../ai " } });
    expect(dialog).toHaveTextContent(
      "Kodare then reads the decisions, tasks and worklog from ../ai. Nothing is moved: what is in /home/u/ai/proj stays there",
    );
    // No rebuild offer: the new folder is not Kodare's layout.
    expect(
      within(dialog).queryByRole("button", { name: "Ask Claude Code to move it…" }),
    ).toBeNull();
    expect(write).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Switch" })));
    expect(write).toHaveBeenCalledWith(
      "p1",
      [{ key: "aiWorkspace.directory", value: "../ai" }],
      null,
    );
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByText("The AI workspace is now ../ai.")).toBeInTheDocument();
  });

  it("emptied, the project's own value goes (the default); Enter switches; Cancel writes nothing", async () => {
    const { section, expand, write } = setup(status());
    let dialog = open(section, expand);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    dialog = open(section, expand);
    const field = within(dialog).getByRole("textbox", { name: "New folder" });
    fireEvent.change(field, { target: { value: "" } });
    expect(dialog).toHaveTextContent("from Kodare's default (workspace)");
    await act(async () => fireEvent.keyDown(field, { key: "Enter" }));
    expect(write).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledWith("p1", [{ key: "aiWorkspace.directory", value: null }], null);
  });

  it("a value the backend refuses is said in the dialog, which stays open", async () => {
    const { section, expand, write } = setup(status());
    const refusal = "aiWorkspace.directory must not contain control characters";
    write.mockRejectedValueOnce(new IpcError("Invalid", refusal));
    const dialog = open(section, expand);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "New folder" }), {
      target: { value: "x" },
    });
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Switch" })));
    expect(within(screen.getByRole("alertdialog")).getByRole("alert")).toHaveTextContent(refusal);
  });

  it("from the older layout to .kodare it offers the rebuild prompt, or just switches (TASK-000083)", async () => {
    const send = vi.fn(async () => undefined);
    const render = vi.fn(async () => ({
      path: ".kodare/prompts/workspace-rebuild.md",
      text: "# Rebuild the AI workspace of p\n",
      unknown: [],
    }));
    const integration = {
      aiwsStatus: vi.fn(),
      kodareMd: { read: vi.fn(), write: vi.fn(), plan: vi.fn() },
      claudeMd: { read: vi.fn(), write: vi.fn(), plan: vi.fn() },
      names: async () => ({ kodareMd: "KODARE.md", claudeMd: "CLAUDE.md" }),
      init: {
        status: async () => ({ available: true, file: { kind: "none" } }),
        render: vi.fn(),
        upperState: () => "claude",
        send,
        start: vi.fn(),
        delivered: vi.fn(),
      },
      rebuild: render,
    } as unknown as IntegrationViewServices;
    const older = status({
      configured: "workspace",
      path: "/p/workspace",
      wirePath: "workspace",
      insideRoot: true,
    });
    const { section, expand, write } = setup(older, integration);
    await act(async () => undefined);
    const dialog = open(section, expand);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "New folder" }), {
      target: { value: ".kodare" },
    });
    expect(dialog).toHaveTextContent("Claude Code can move the material into .kodare/ first");
    expect(within(dialog).getByRole("button", { name: "Switch without moving" })).toBeEnabled();
    await act(async () =>
      fireEvent.click(within(dialog).getByRole("button", { name: "Ask Claude Code to move it…" })),
    );
    expect(render).toHaveBeenCalledWith("p1");
    // The change dialog gave way to the rebuild question; nothing is switched or sent yet.
    const ask = screen.getByRole("alertdialog", {
      name: "Ask Claude Code to rebuild the AI workspace?",
    });
    expect(
      screen.queryByRole("alertdialog", { name: "Change the AI workspace folder?" }),
    ).toBeNull();
    expect(within(ask).getByLabelText("The rebuild prompt").textContent).toContain(
      "# Rebuild the AI workspace of p",
    );
    expect(write).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    await act(async () =>
      fireEvent.click(within(ask).getByRole("button", { name: "Send to Claude Code" })),
    );
    expect(send).toHaveBeenCalledWith(
      "p1",
      "Read .kodare/prompts/workspace-rebuild.md in the project root folder and follow the instructions in it.",
      [".kodare/prompts/workspace-rebuild.md"],
    );
    expect(write).not.toHaveBeenCalled();
  });
});
