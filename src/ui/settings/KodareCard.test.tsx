// TASK-000111 (DEC-000051; AC-M8-07): Settings › This project › Kodare in this project — one card of ordered steps,
// each with its state and only its next action, done steps folded to one line; the old sections' ids are the steps'
// headings; nothing is written by looking; Check again reads every part again.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AiwsStatus,
  Baseline,
  BlockPlan,
  BlockState,
  EffectiveSettings,
  SharedConfig,
} from "../../ipc/types";
import type { AiwsServices } from "../../session/aiwsActions";
import { createKodareMdDrafts } from "../../state/kodareMdDrafts";
import { fakePlan } from "../../state/kodareMdDrafts.testkit";
import { createProjectSettingsStore, setProjectSettings } from "../../state/projectSettingsStore";
import type { ManagedFileServices } from "../integration/ClaudeMdSection";
import type { IntegrationViewServices } from "../integration/IntegrationSection";
import { KodareCard } from "./KodareCard";
import type { ProjectSettingsServices } from "./ProjectSettings";

afterEach(cleanup);

const base: Baseline = { mtimeNs: "1", size: 1, sha256: "a" };

const settings = {
  aiWorkspace: { defaultDirectory: "workspace", projectDirectory: ".kodare" },
} as unknown as EffectiveSettings;

const ready: AiwsStatus = {
  configured: ".kodare",
  source: "project",
  path: "/p/.kodare",
  wirePath: ".kodare",
  homePath: null,
  insideRoot: true,
  state: "ok",
  needsConfirmation: false,
  caution: null,
  owner: { kind: "self" },
  previous: null,
  heldBy: null,
};

function file(text: string | null, state: BlockState): ManagedFileServices {
  let now = text;
  return {
    read: vi.fn(async () => (now === null ? null : { text: now, baseline: base })),
    write: vi.fn(async (_id: string, t: string) => {
      now = t;
      return { kind: "saved" as const, baseline: base };
    }),
    plan: vi.fn(async (): Promise<BlockPlan> => ({
      state: now === null ? { kind: "notInstalled" } : state,
      next: "BLOCK\n",
      refused: null,
    })),
  };
}

const layoutShared: SharedConfig = {
  sources: {},
  movable: [],
  exclude: [],
  gitignore: { state: "shared" },
  layout: {
    items: [
      { name: "KODARE.md", folder: false, shared: false },
      { name: "config.json", folder: false, shared: true },
    ],
    current: "*\n!/config.json\n",
    problem: null,
  },
};

function setup(
  opts: { aiws?: AiwsStatus; kodareMd?: string | null; claudeMd?: ManagedFileServices } = {},
) {
  const listeners = new Set<(s: AiwsStatus) => void>();
  let current = opts.aiws ?? ready;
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
    create: vi.fn(async () => undefined),
    takeOwnership: vi.fn(async () => undefined),
    initialize: vi.fn(),
    dismissPrevious: vi.fn(async () => undefined),
    refresh: vi.fn(async () => undefined),
    openSettings: vi.fn(),
    showInFiles: vi.fn(),
  };
  const kodareText = opts.kodareMd === undefined ? null : opts.kodareMd;
  const kodareRead = vi.fn(async () =>
    kodareText === null ? null : { text: kodareText, baseline: base },
  );
  const kodareWrite = vi.fn(async (_id: string, _t: string, _b: unknown) => ({
    kind: "saved" as const,
    baseline: base,
  }));
  const kodareMd = createKodareMdDrafts({ read: kodareRead, write: kodareWrite, plan: fakePlan });
  const claudeMd = opts.claudeMd ?? file(null, { kind: "upToDate" });
  const initStatus = vi.fn(async () => ({ available: true, file: { kind: "none" as const } }));
  const integration = {
    aiwsStatus: vi.fn(async () => current),
    kodareMd: file(null, { kind: "upToDate" }),
    claudeMd,
    names: vi.fn(async () => ({ kodareMd: ".kodare/KODARE.md", claudeMd: ".claude/CLAUDE.md" })),
    init: {
      status: initStatus,
      render: vi.fn(),
      upperState: () => "shell",
      send: vi.fn(),
      start: vi.fn(),
      delivered: vi.fn(),
    },
    rebuild: vi.fn(),
  } as unknown as IntegrationViewServices;
  const store = createProjectSettingsStore();
  setProjectSettings(store, "p1", {
    github: { notifications: true, showOwner: true },
    version: "v1",
    shared: layoutShared,
  });
  const services: ProjectSettingsServices = {
    store,
    name: () => "p1",
    write: vi.fn(async () => undefined),
    aiws,
    kodareMd,
    claudeMd,
    integration,
    layoutShare: vi.fn(async () => undefined),
  };
  return { services, aiws, emit, kodareRead, kodareWrite, claudeMd, initStatus, integration };
}

async function show(services: ProjectSettingsServices) {
  await act(async () => {
    render(<KodareCard projectId="p1" services={services} settings={settings} />);
  });
}

const card = () => screen.getByRole("region", { name: "Kodare in this project" });
const step = (name: string) => screen.getByRole("region", { name });
const line = (name: string) => step(name).querySelector("[role='status']")!;

describe("Kodare in this project", () => {
  it("the steps in order, numbered; a done step is one line, the next one shows its action", async () => {
    const { services, kodareWrite } = setup();
    await show(services);
    const titles = within(card())
      .getAllByRole("heading", { level: 5 })
      .map((h) => h.textContent);
    expect(titles).toEqual([
      "AI workspace",
      "KODARE.md",
      "CLAUDE.md",
      "Initialize",
      "Share in Git",
    ]);
    // The old sections' ids are the steps' headings (links into Settings keep working).
    for (const id of ["settings-ai-workspace", "settings-kodare-md", "settings-claude-md"])
      expect(document.getElementById(id)).not.toBeNull();
    expect(document.getElementById("settings-project-integration")).toHaveTextContent(
      "Kodare in this project",
    );
    // 1: ready, folded.
    expect(line("AI workspace")).toHaveTextContent(".kodare is ready");
    expect(step("AI workspace").querySelector(".settings__step-mark")).toHaveTextContent("✓");
    expect(
      within(step("AI workspace")).queryByRole("button", { name: "Change folder…" }),
    ).toBeNull();
    // 2: missing, named where it is, its one action.
    expect(line("KODARE.md")).toHaveTextContent(".kodare/KODARE.md does not exist");
    expect(step("KODARE.md").querySelector(".settings__step-mark")).toHaveTextContent("2");
    expect(
      within(step("KODARE.md"))
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Create KODARE.md"]);
    expect(line("CLAUDE.md")).toHaveTextContent(".claude/CLAUDE.md does not exist");
    expect(line("Initialize")).toHaveTextContent("Not initialized yet");
    expect(within(step("Initialize")).getByRole("button", { name: "Initialize…" })).toBeEnabled();
    // Kodare's layout: no rebuild.
    expect(screen.queryByRole("button", { name: "Rebuild into Kodare's layout…" })).toBeNull();
    expect(line("Share in Git")).toHaveTextContent("1 of 2 go to Git: config.json");
    // Nothing was written by looking.
    expect(kodareWrite).not.toHaveBeenCalled();
  });

  it("Create KODARE.md writes only Kodare's section; the step folds", async () => {
    const { services, kodareWrite } = setup();
    await show(services);
    await act(async () =>
      fireEvent.click(within(step("KODARE.md")).getByRole("button", { name: "Create KODARE.md" })),
    );
    expect(kodareWrite).toHaveBeenCalledWith("p1", "SECTION\n\n", null);
    expect(line("KODARE.md")).toHaveTextContent(".kodare/KODARE.md is up to date");
    expect(screen.getByText(".kodare/KODARE.md created.")).toBeInTheDocument();
  });

  it("an AI workspace that is not ready holds the files back (their blocks name its folders)", async () => {
    const { services } = setup({ aiws: { ...ready, state: "missing", owner: null } });
    await show(services);
    expect(line("AI workspace")).toHaveTextContent(".kodare does not exist yet");
    expect(
      within(step("AI workspace")).getByRole("button", { name: "Create folder" }),
    ).toBeEnabled();
    expect(
      within(step("KODARE.md")).getByRole("button", { name: "Create KODARE.md" }),
    ).toBeDisabled();
    expect(
      within(step("CLAUDE.md")).getByRole("button", { name: "Create CLAUDE.md" }),
    ).toBeDisabled();
    expect(
      within(step("CLAUDE.md")).getByText("Once the AI workspace is ready."),
    ).toBeInTheDocument();
  });

  it("the older layout: Rebuild into Kodare's layout… is the Initialize step's first action", async () => {
    const { services } = setup({
      aiws: { ...ready, configured: "workspace", path: "/p/workspace", wirePath: "workspace" },
    });
    await show(services);
    expect(line("AI workspace")).toHaveTextContent("workspace is ready");
    const buttons = within(step("Initialize"))
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(buttons).toEqual(["Rebuild into Kodare's layout…", "Initialize…"]);
  });

  it("an AI workspace outside the project is named by its path", async () => {
    const { services } = setup({
      aiws: {
        ...ready,
        configured: "~/ai/p",
        path: "/home/u/ai/p",
        homePath: "~/ai/p",
        wirePath: null,
        insideRoot: false,
      },
    });
    await show(services);
    expect(line("AI workspace")).toHaveTextContent("~/ai/p is ready");
    fireEvent.click(within(step("AI workspace")).getByRole("button", { name: "Details" }));
    expect(step("AI workspace")).toHaveTextContent("/home/u/ai/p (outside the project)");
  });

  it("Check again reads every part again", async () => {
    const { services, aiws, kodareRead, claudeMd, initStatus, integration } = setup();
    await show(services);
    const before = {
      kodare: kodareRead.mock.calls.length,
      claude: vi.mocked(claudeMd.read).mock.calls.length,
      init: initStatus.mock.calls.length,
    };
    await act(async () =>
      fireEvent.click(within(card()).getByRole("button", { name: "Check again" })),
    );
    expect(aiws.refresh).toHaveBeenCalledWith("p1");
    expect(kodareRead.mock.calls.length).toBe(before.kodare + 1);
    expect(vi.mocked(claudeMd.read).mock.calls.length).toBe(before.claude + 1);
    expect(initStatus.mock.calls.length).toBe(before.init + 1);
    expect(integration.names).toHaveBeenCalledTimes(2);
  });

  it("another AI workspace: the files are read again and named where they are now", async () => {
    const { services, emit, claudeMd, integration } = setup();
    await show(services);
    const reads = vi.mocked(claudeMd.read).mock.calls.length;
    vi.mocked(integration.names).mockResolvedValue({
      kodareMd: "KODARE.md",
      claudeMd: "CLAUDE.md",
    });
    await act(async () =>
      emit({ ...ready, configured: "workspace", path: "/p/workspace", wirePath: "workspace" }),
    );
    expect(vi.mocked(claudeMd.read).mock.calls.length).toBe(reads + 1);
    expect(line("CLAUDE.md")).toHaveTextContent(/^CLAUDE.md does not exist/);
  });

  it("without live status it reads the AI workspace once, and says why it cannot", async () => {
    const { services, integration } = setup();
    vi.mocked(integration.aiwsStatus).mockRejectedValueOnce(new Error("gone"));
    await show({ ...services, aiws: undefined });
    expect(line("AI workspace")).toHaveTextContent("The AI workspace cannot be read: gone");
  });
});
