// T-M5-07 — the Explorer's "AI workspace" node (REQ-AIW-10, AC-M5-11 (E), AC-M5-04 (E)) against a fake backend: shown
// only for an AI workspace outside the project, its states and actions, its tree under `root: "aiWorkspace"`, its own
// expanded folders, the badge on the folder inside the project, and moves between the two roots refused (D-116).
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AiwsStatus, DirEntry, DirListing, DropMessage, RootKind } from "../../ipc/types";
import { IpcError } from "../../ipc/types";
import type { AiwsServices } from "../../session/aiwsActions";
import type { ExplorerState } from "../../state/projects";
import type { ExplorerServices } from "./ExplorerHost";
import { ExplorerPanel } from "./ExplorerPanel";
import { aiwsTreeServices } from "./AiwsNode";
import { CROSS_ROOT_REFUSAL } from "./ExplorerTree";

afterEach(cleanup);

const entry = (path: string, kind: DirEntry["kind"], patch: Partial<DirEntry> = {}): DirEntry => ({
  name: path.split("/").pop()!,
  path,
  kind,
  symlink: false,
  outsideRoot: false,
  broken: false,
  excluded: false,
  ...patch,
});

const PROJECT: Record<string, DirEntry[]> = {
  "": [entry("docs", "dir"), entry("src", "dir"), entry("README.md", "file")],
  docs: [entry("docs/ai", "dir")],
};
const AIWS: Record<string, DirEntry[]> = {
  "": [
    entry("worklog", "dir"),
    entry("README.md", "file"),
    entry("escape", "dir", { symlink: true, outsideRoot: true }),
  ],
  worklog: [entry("worklog/worklog.md", "file")],
};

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

function setup(initial: AiwsStatus | null, explorer: Partial<ExplorerState> = {}) {
  const listings: Record<RootKind, Record<string, DirEntry[]>> = {
    project: structuredClone(PROJECT),
    aiWorkspace: structuredClone(AIWS),
    prompts: {},
  };
  const fsListDir = vi.fn(
    async (
      _id: string,
      path: string,
      _ex: boolean,
      root: RootKind = "project",
    ): Promise<DirListing> => {
      const entries = listings[root][path];
      if (!entries) throw new IpcError("NotFound", `${path} does not exist`);
      return { entries, limited: false };
    },
  );
  const ok = vi.fn(async () => "x");
  const ipc = {
    fsListDir,
    fsRename: vi.fn(async () => "x"),
    fsImportDrop: vi.fn(async () => ({ copied: ["dropped.txt"], failed: [] })),
    dropDiscard: vi.fn(async () => undefined),
    fsCreateFile: ok,
    fsCreateDir: ok,
    fsTrash: vi.fn(async () => undefined),
    fsMove: vi.fn(async () => "x"),
    fsCopy: vi.fn(async () => "x"),
    fsDuplicate: vi.fn(async () => "x"),
    revealInFileManager: vi.fn(async () => undefined),
    terminalCd: vi.fn(async () => undefined),
    clipboardWrite: vi.fn(async () => undefined),
    searchStart: vi.fn(async () => "s"),
    searchCancel: vi.fn(async () => undefined),
    fsListFiles: vi.fn(async () => ({ files: [], limited: false })),
  };
  const statusListeners = new Set<(s: AiwsStatus) => void>();
  let current = initial;
  const aiws: AiwsServices = {
    current: () => current,
    subscribe: (_id, l) => {
      statusListeners.add(l);
      return () => void statusListeners.delete(l);
    },
    create: vi.fn(async () => undefined),
    takeOwnership: vi.fn(async () => undefined),
    initialize: vi.fn(),
    dismissPrevious: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    openSettings: vi.fn(),
    showInFiles: vi.fn(),
  };
  const dropListeners = new Set<(m: DropMessage) => void>();
  const services: ExplorerServices = {
    ipc,
    aiws,
    drops: {
      subscribe: (l) => {
        dropListeners.add(l);
        return () => void dropListeners.delete(l);
      },
    },
    notify: vi.fn(),
    selected: vi.fn(),
    openFile: vi.fn(),
    openHit: vi.fn(async () => true),
    pathMoved: vi.fn(),
  };
  let state: ExplorerState = { expanded: [], showExcluded: false, ...explorer };
  function Harness() {
    const [s, set] = useState(state);
    return (
      <ExplorerPanel
        projectId="p1"
        root="/home/u/proj"
        explorer={s}
        services={services}
        updateExplorer={(_id, fn) =>
          set((x) => {
            state = fn(x);
            return state;
          })
        }
      />
    );
  }
  render(<Harness />);
  const emit = (next: AiwsStatus) => {
    current = next;
    act(() => statusListeners.forEach((l) => l(next)));
  };
  return { ipc, aiws, services, emit, state: () => state, drop: dropListeners };
}

const node = () => screen.getByRole("region", { name: /AI workspace/ });
const aiwsTree = () => screen.getByRole("tree", { name: "AI workspace files" });

describe("the AI workspace node", () => {
  it("is shown for an AI workspace outside the project: its name, its path as tooltip, its files", async () => {
    const { ipc, services } = setup(status());
    const toggle = within(node()).getByRole("button", { name: /AI workspace\s*proj/ });
    expect(toggle).toHaveAttribute("title", "/home/u/ai/proj");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    // Its listing is asked under its own root; the project's under the project's.
    await waitFor(() => expect(within(aiwsTree()).getByText("worklog")).toBeInTheDocument());
    expect(ipc.fsListDir).toHaveBeenCalledWith("p1", "", false, "aiWorkspace");
    expect(ipc.fsListDir).toHaveBeenCalledWith("p1", "", false);
    // A file opens as an AI-workspace document.
    fireEvent.click(within(aiwsTree()).getByText("README.md"));
    expect(services.openFile).toHaveBeenCalledWith("p1", "README.md", {
      preview: true,
      root: "aiWorkspace",
    });
    // A link leading out of it is marked as such.
    expect(within(aiwsTree()).getByRole("treeitem", { name: /escape/ })).toHaveAccessibleName(
      "escape, link outside the AI workspace, cannot be opened",
    );
    // Collapsing hides its tree.
    fireEvent.click(toggle);
    expect(screen.queryByRole("tree", { name: "AI workspace files" })).toBeNull();
  });

  it("keeps its expanded folders apart from the project's (persisted as aiwsExpanded)", async () => {
    const { ipc, state } = setup(status(), { expanded: ["docs"], aiwsExpanded: ["worklog"] });
    await waitFor(() => expect(within(aiwsTree()).getByText("worklog.md")).toBeInTheDocument());
    expect(ipc.fsListDir).toHaveBeenCalledWith("p1", "worklog", false, "aiWorkspace");
    fireEvent.click(within(aiwsTree()).getByText("worklog"));
    expect(state().aiwsExpanded).toEqual([]);
    expect(state().expanded).toEqual(["docs"]);
  });

  it("is not shown inside the project: the folder carries the badge there (D-138)", async () => {
    setup(status({ insideRoot: true, wirePath: "docs/ai", path: "/home/u/proj/docs/ai" }), {
      expanded: ["docs"],
    });
    expect(screen.queryByRole("region", { name: /AI workspace/ })).toBeNull();
    const row = await screen.findByRole("treeitem", { name: "ai, AI workspace" });
    expect(row).toHaveTextContent("AI workspace");
  });

  it("follows a status change", async () => {
    const { emit } = setup(null);
    expect(screen.queryByRole("region", { name: /AI workspace/ })).toBeNull();
    emit(status({ state: "missing", owner: null }));
    expect(node()).toHaveTextContent("Missing");
    emit(status({ insideRoot: true, wirePath: "workspace" }));
    expect(screen.queryByRole("region", { name: /AI workspace/ })).toBeNull();
  });

  it("a missing one is created only after a confirmation naming the path (AC-M5-04)", async () => {
    const { aiws, ipc } = setup(status({ state: "missing", owner: null }));
    expect(node()).toHaveTextContent("The folder does not exist");
    // Nothing is listed or created by showing or expanding it.
    expect(ipc.fsListDir).not.toHaveBeenCalledWith("p1", "", false, "aiWorkspace");
    fireEvent.click(within(node()).getByRole("button", { name: "Create AI workspace…" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog).toHaveTextContent("/home/u/ai/proj");
    expect(dialog).toHaveTextContent("this project's settings");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(aiws.create).not.toHaveBeenCalled();
    fireEvent.click(within(node()).getByRole("button", { name: "Create AI workspace…" }));
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "Create" }),
      ),
    );
    expect(aiws.create).toHaveBeenCalledWith("p1", "/home/u/ai/proj");
  });

  it("an unconfirmed one points to the project trust (D-135), nothing listed", () => {
    const { aiws, ipc } = setup(status({ state: "unconfirmed", owner: null }));
    expect(node()).toHaveTextContent("Not confirmed");
    expect(node()).toHaveTextContent("until you trust this project");
    fireEvent.click(within(node()).getByRole("button", { name: "Trust this project…" }));
    expect(aiws.openSettings).toHaveBeenCalledWith("p1");
    expect(ipc.fsListDir).not.toHaveBeenCalledWith("p1", "", false, "aiWorkspace");
  });

  it("a refused folder says why, lists nothing; a sensitive one is listed with a warning (D-143)", () => {
    const { ipc, emit } = setup(
      status({
        state: "refused",
        owner: null,
        caution: "it holds your SSH keys (~/.ssh); Kodare does not use it as an AI workspace",
      }),
    );
    expect(node()).toHaveTextContent("Refused");
    expect(node()).toHaveTextContent("Refused: it holds your SSH keys");
    expect(node().querySelector(".aiws-node__note--error")).not.toBeNull();
    expect(ipc.fsListDir).not.toHaveBeenCalledWith("p1", "", false, "aiWorkspace");

    emit(status({ caution: "it is a hidden folder in your home folder" }));
    expect(node()).toHaveTextContent("Sensitive folder");
    expect(node().querySelector(".aiws-node__note--warning")).toHaveTextContent(
      "it is a hidden folder in your home folder",
    );
  });

  it("not a folder / no access: the reason and Check again only", async () => {
    const { aiws, emit } = setup(status({ state: "notADirectory", owner: null }));
    expect(node()).toHaveTextContent("Not a folder");
    expect(
      within(node())
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual([expect.stringContaining("AI workspace"), "Check again"]);
    await act(async () =>
      fireEvent.click(within(node()).getByRole("button", { name: "Check again" })),
    );
    expect(aiws.refresh).toHaveBeenCalledWith("p1");
    emit(status({ state: "inaccessible", owner: null }));
    expect(node()).toHaveTextContent("No access");
  });

  it("another project's record or lock is named; take ownership goes through Settings, a lock only by closing it", async () => {
    const other = { kind: "other", projectId: "q", projectRoot: "/w/q", name: "q" } as const;
    const { aiws, emit } = setup(status({ owner: other }));
    expect(node()).toHaveTextContent("Its owner record names the project q (/w/q)");
    fireEvent.click(within(node()).getByRole("button", { name: "Project settings…" }));
    expect(aiws.openSettings).toHaveBeenCalledWith("p1");
    // Still browsable: the files are the user's.
    await waitFor(() => expect(within(aiwsTree()).getByText("worklog")).toBeInTheDocument());
    emit(
      status({
        owner: other,
        heldBy: { projectRoot: "/w/q", name: "q", pid: 9, thisProject: false },
      }),
    );
    expect(node()).toHaveTextContent("In use by the project q (/w/q)");
    expect(within(node()).queryByRole("button", { name: "Project settings…" })).toBeNull();
    expect(within(node()).getByRole("button", { name: "Check again" })).toBeInTheDocument();
  });

  it("a read-only one has no write entries in its menu, and no terminal in any", async () => {
    setup(status({ state: "notWritable" }));
    await waitFor(() => expect(within(aiwsTree()).getByText("worklog")).toBeInTheDocument());
    fireEvent.contextMenu(within(aiwsTree()).getByText("README.md"));
    const items = screen.getAllByRole("menuitem").map((m) => m.textContent);
    expect(items).not.toContain("Rename");
    expect(items).not.toContain("Move to trash");
    expect(items).not.toContain("Open in terminal");
    expect(items).toContain("Copy path");
  });

  it("every file operation of its tree goes to its own root; moves stay inside it (D-116)", async () => {
    const { ipc, services } = setup(null);
    const t = aiwsTreeServices(services);
    await t.ipc.fsRename("p1", "a", "b");
    await t.ipc.fsMove("p1", "a", "d");
    await t.ipc.fsCopy("p1", "a", "d");
    await t.ipc.fsTrash("p1", "a");
    await t.ipc.fsDuplicate("p1", "a");
    await t.ipc.fsCreateFile("p1", "", "n");
    await t.ipc.fsImportDrop("p1", "tok", "");
    await t.ipc.revealInFileManager("p1", "a");
    expect(ipc.fsRename).toHaveBeenCalledWith("p1", "a", "b", "aiWorkspace");
    expect(ipc.fsMove).toHaveBeenCalledWith("p1", "a", "d", "aiWorkspace", "aiWorkspace");
    expect(ipc.fsCopy).toHaveBeenCalledWith("p1", "a", "d", "aiWorkspace", "aiWorkspace");
    expect(ipc.fsTrash).toHaveBeenCalledWith("p1", "a", "aiWorkspace");
    expect(ipc.fsDuplicate).toHaveBeenCalledWith("p1", "a", "aiWorkspace");
    expect(ipc.fsCreateFile).toHaveBeenCalledWith("p1", "", "n", "aiWorkspace");
    expect(ipc.fsImportDrop).toHaveBeenCalledWith("p1", "tok", "", "aiWorkspace");
    expect(ipc.revealInFileManager).toHaveBeenCalledWith("p1", "a", "aiWorkspace");
    t.pathMoved("p1", "a", "b");
    expect(services.pathMoved).toHaveBeenCalledWith("p1", "a", "b", "aiWorkspace");
    // F-M5-04 (M5 review): a folder of the AI workspace never reaches the terminals as a project path.
    await expect(t.ipc.terminalCd("p1", "worklog")).rejects.toThrow("AI workspace");
    expect(ipc.terminalCd).not.toHaveBeenCalled();
  });

  it("a drag from the project tree released over the AI workspace's tree is refused with the reason", async () => {
    const { services, ipc } = setup(status());
    await waitFor(() => expect(within(aiwsTree()).getByText("worklog")).toBeInTheDocument());
    const projectTree = screen.getByRole("tree", { name: "Files" });
    const source = await within(projectTree).findByText("README.md");
    const target = within(aiwsTree()).getByText("worklog");
    const original = document.elementFromPoint;
    document.elementFromPoint = () => target;
    try {
      fireEvent.pointerDown(source, { button: 0, clientX: 0, clientY: 0 });
      fireEvent.pointerMove(window, { buttons: 1, clientX: 30, clientY: 30 });
      fireEvent.pointerUp(window, { clientX: 30, clientY: 30 });
    } finally {
      document.elementFromPoint = original;
    }
    expect(services.notify).toHaveBeenCalledWith(CROSS_ROOT_REFUSAL);
    expect(ipc.fsMove).not.toHaveBeenCalled();
  });

  it("a native drop over its tree is imported there, not discarded by the project tree", async () => {
    const { ipc, drop } = setup(status());
    await waitFor(() => expect(within(aiwsTree()).getByText("worklog")).toBeInTheDocument());
    const target = within(aiwsTree()).getByText("worklog");
    const original = document.elementFromPoint;
    document.elementFromPoint = () => target;
    try {
      await act(async () =>
        drop.forEach((l) => l({ drop: { token: "t1", position: { x: 5, y: 5 } } } as DropMessage)),
      );
    } finally {
      document.elementFromPoint = original;
    }
    expect(ipc.fsImportDrop).toHaveBeenCalledWith("p1", "t1", "worklog", "aiWorkspace");
    expect(ipc.dropDiscard).not.toHaveBeenCalled();
  });
});
