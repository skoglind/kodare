import { describe, expect, it, vi } from "vitest";
import { aiwsStatus, managedFile } from "../../test/aiwsFixtures";
import type { AiwsStatus, BlockState } from "../../ipc/types";
import { integrationPaths } from "./agentFiles";
import { onProjectOpen, type OpenDeps } from "./integration";

const aiws = (patch: Partial<AiwsStatus> = {}) =>
  aiwsStatus({
    configured: "workspace",
    path: "/p/workspace",
    wirePath: "workspace",
    owner: null,
    ...patch,
  });

const FINE: BlockState = { kind: "upToDate" };
const NONE: BlockState = { kind: "notInstalled" };
const OLD: BlockState = { kind: "updateAvailable", installed: 0 };

/** Of a project whose parts are all up to date, but for `over`. */
function deps(over: Partial<OpenDeps> = {}) {
  const files = { kodareMd: managedFile("K", FINE), claude: managedFile("C", FINE) };
  const codex = managedFile("A", OLD);
  const notify = vi.fn();
  const d: OpenDeps = {
    aiwsStatus: async () => aiws(),
    kodareMd: files.kodareMd,
    agentMd: { claude: files.claude, codex },
    names: async () => integrationPaths(false),
    agent: "claude",
    projectName: () => "alpha",
    notify,
    ...over,
  };
  return { d, notify };
}
const unreadable = () => {
  const file = managedFile("K", FINE);
  file.read = vi.fn(async () => Promise.reject(new Error("no permission")));
  return file;
};
const rulesWith = (...paths: string[]) => {
  const root = "project" as const;
  const old = { root, onDisk: 3, bundled: 4, edited: false, sha256: "a", content: "x" };
  const updates = vi.fn(async () => paths.map((path) => ({ path, ...old })));
  return { updates, read: vi.fn(), write: vi.fn(), render: vi.fn() };
};

describe("the one notice at project open", () => {
  it.each<[string, Partial<OpenDeps>, string | null]>([
    ["every part up to date", {}, null],
    [
      "nothing there: a project that has not opted in",
      { kodareMd: managedFile(null, NONE), agentMd: { claude: managedFile("my own", NONE) } },
      null,
    ],
    [
      "a KODARE.md that the agent's file does not point to",
      { agentMd: { claude: managedFile("my own", NONE) } },
      "CLAUDE.md: No Kodare part",
    ],
    [
      "the same, and the agent has no file",
      { agent: "codex", agentMd: { codex: managedFile(null, NONE) } },
      "AGENTS.md: Not created yet",
    ],
    [
      "an older part; a missing file is the view's, not named here",
      { kodareMd: managedFile(null, NONE), agentMd: { claude: managedFile("mine", OLD) } },
      "CLAUDE.md: Update available",
    ],
    [
      "one changed by hand",
      { agentMd: { claude: managedFile("mine", { kind: "userModified", installed: 1 }) } },
      "CLAUDE.md: Update available · changed by hand",
    ],
    ["the file of the project's own agent", { agent: "codex" }, "AGENTS.md: Update available"],
    ["an agent that reads none that Kodare knows", { agent: "unknown" }, null],
    [
      "older rule files",
      { rules: rulesWith("workspace/tasks/README.md") },
      "an update of workspace/tasks/README.md",
    ],
    [
      "a missing AI workspace: the set-up asks about it",
      { aiwsStatus: async () => aiws({ state: "missing" }) },
      null,
    ],
    [
      "an AI workspace that cannot be used",
      { aiwsStatus: async () => aiws({ state: "notADirectory" }) },
      "the AI workspace workspace is not a folder",
    ],
    ["a file that cannot be read: the view says why", { kodareMd: unreadable() }, null],
    [
      "an AI workspace that cannot be read",
      { aiwsStatus: async () => Promise.reject(new Error("gone")) },
      null,
    ],
  ])("%s", async (_name, over, said) => {
    const { d, notify } = deps(over);
    await onProjectOpen("p1", d);
    expect(notify.mock.calls).toEqual(
      said === null
        ? []
        : [[`Kodare in alpha: ${said} (Settings › Project › Kodare in this project).`]],
    );
    // Changes are previewed where they are made: opening a project writes nothing.
    for (const file of [d.kodareMd, ...Object.values(d.agentMd)])
      expect(file.write).not.toHaveBeenCalled();
    if (d.rules) expect(d.rules.write).not.toHaveBeenCalled();
  });
});
