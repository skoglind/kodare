// TASK-000100 (DEC-000049): the Documents window's terminal follows the open document's folder — a `cd` at an idle
// prompt, the folder offered as a suggestion while a command runs or the command line holds unsent input.
import { describe, expect, it, vi } from "vitest";
import { IpcError, type TerminalFollow } from "../ipc/types";
import { asCwd, asFolder, createFollower, folderOf } from "./terminalFollow";

const flush = () => new Promise((r) => setTimeout(r, 0));

function setup(answer: TerminalFollow | Error = "typed") {
  const cd = vi.fn(async (_folder: string): Promise<TerminalFollow> => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const notify = vi.fn();
  const f = createFollower({ cd, notify });
  const suggestion = () => f.store.getState().suggestion;
  return {
    f,
    cd,
    notify,
    suggestion,
    answer: (a: TerminalFollow | Error) => {
      answer = a;
    },
  };
}

describe("the folder a document is followed to (TASK-000100)", () => {
  it("is a project file's folder; nothing for an untitled document, a view or a file outside the project", () => {
    expect(folderOf({ kind: "file", path: "src/ui/a.ts", root: "project" })).toBe("src/ui");
    expect(folderOf({ kind: "file", path: "README.md", root: "project" })).toBe("");
    expect(folderOf({ kind: "file", path: "notes/x.md", root: "aiWorkspace" })).toBeNull();
    expect(folderOf({ kind: "untitled", path: null, root: "project" })).toBeNull();
    expect(folderOf({ kind: "view", path: null, root: "project" })).toBeNull();
    expect(folderOf(null)).toBeNull();
    expect(asFolder(".")).toBe("");
    expect(asFolder("src")).toBe("src");
    expect(asCwd("")).toBe(".");
    expect(asCwd("src")).toBe("src");
  });
});

describe("following the document (TASK-000100, DEC-000049)", () => {
  it("types the cd at an idle prompt, and nothing where the shell already is", async () => {
    const t = setup();
    t.f.started(".");
    t.f.want("");
    expect(t.cd).not.toHaveBeenCalled();
    t.f.want("src");
    await flush();
    expect(t.cd).toHaveBeenCalledWith("src");
    expect(t.suggestion()).toBeNull();
    // Typed: the shell is there now; the same folder again types nothing.
    t.f.want("src");
    expect(t.cd).toHaveBeenCalledTimes(1);
  });

  it("waits for the shell: a folder wanted before it started is followed once it has", async () => {
    const t = setup();
    t.f.want("docs");
    expect(t.cd).not.toHaveBeenCalled();
    t.f.started(".");
    await flush();
    expect(t.cd).toHaveBeenCalledWith("docs");
    // Started where it is wanted: nothing typed.
    t.cd.mockClear();
    t.f.ended();
    t.f.started("docs");
    expect(t.cd).not.toHaveBeenCalled();
  });

  it("offers the folder while a command runs, and drops the offer once the shell is there", async () => {
    const t = setup("busy");
    t.f.started(".");
    t.f.want("src");
    await flush();
    expect(t.suggestion()).toBe("src");
    expect(t.f.store.getState().reason).toBe("busy");
    // Never typed by itself later.
    t.f.cwd(".");
    await flush();
    expect(t.cd).toHaveBeenCalledTimes(1);
    expect(t.suggestion()).toBe("src");
    t.f.cwd("src");
    expect(t.suggestion()).toBeNull();
  });

  it("holds back while the command line holds the user's unsent input, until an Enter or Ctrl+C", async () => {
    const t = setup();
    t.f.started(".");
    t.f.input("git sta");
    t.f.want("src");
    expect(t.cd).not.toHaveBeenCalled();
    expect(t.suggestion()).toBe("src");
    expect(t.f.store.getState().reason).toBe("unsent");
    // Terminal reports (focus, mouse) are not input.
    t.f.input("\r");
    t.f.input("\x1b[I");
    t.f.want("docs");
    await flush();
    expect(t.cd).toHaveBeenCalledWith("docs");
    t.f.input("vim x");
    t.f.input("\x03");
    t.f.want("lib");
    await flush();
    expect(t.cd).toHaveBeenLastCalledWith("lib");
    // A new shell has an empty prompt.
    t.f.input("half");
    t.f.ended();
    t.f.started(".");
    t.f.want("src");
    await flush();
    expect(t.cd).toHaveBeenLastCalledWith("src");
  });

  it("types the offered folder on the user's click, and says so when a command still runs", async () => {
    const t = setup("busy");
    t.f.started(".");
    t.f.want("src");
    await flush();
    await t.f.accept();
    expect(t.cd).toHaveBeenCalledTimes(2);
    expect(t.notify).toHaveBeenCalledWith(
      "A command is running in the terminal; nothing was typed.",
    );
    expect(t.suggestion()).toBe("src");
    t.answer("typed");
    await t.f.accept();
    expect(t.suggestion()).toBeNull();
    // The click is the user's own request: typed even over unsent input (the backend clears the line first).
    t.answer("busy");
    t.f.want("docs");
    await flush();
    t.f.input("draft");
    t.answer("typed");
    await t.f.accept();
    expect(t.cd).toHaveBeenLastCalledWith("docs");
    expect(t.suggestion()).toBeNull();
  });

  it("ignores a late answer for a folder no longer wanted, and drops the offer for a tab without a folder", async () => {
    const t = setup("busy");
    t.f.started(".");
    t.f.want("a");
    t.answer("typed");
    t.f.want("b");
    await flush();
    expect(t.suggestion()).toBeNull();
    t.answer("busy");
    t.f.want("c");
    await flush();
    expect(t.suggestion()).toBe("c");
    t.f.want(null);
    expect(t.suggestion()).toBeNull();
    t.f.want("d");
    await flush();
    t.f.dismiss();
    expect(t.suggestion()).toBeNull();
  });

  it("says why it could not follow, and offers nothing then", async () => {
    const t = setup(new IpcError("Invalid", "the folder's path contains a backslash"));
    t.f.started(".");
    t.f.want("a\\b");
    await flush();
    expect(t.notify).toHaveBeenCalledWith(
      "The terminal could not follow to a\\b: the folder's path contains a backslash",
    );
    expect(t.suggestion()).toBeNull();
  });

  it("follows nothing while no shell runs", async () => {
    const t = setup();
    t.f.started(".");
    t.f.ended();
    t.f.want("src");
    await flush();
    expect(t.cd).not.toHaveBeenCalled();
  });
});
