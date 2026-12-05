// T-M1-05 — IPC wrappers: command names/arguments match the Rust commands; errors become IpcError.
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
class FakeChannel {
  onmessage: (m: unknown) => void = () => undefined;
}
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...a: unknown[]) => invoke(...a),
  Channel: FakeChannel,
}));

const { tauriIpc, toIpcError } = await import("./commands");
const { projectState } = await import("../test/fixtures");
const session = { projects: ["/a"], active: 0, recent: [] };
const { IpcError } = await import("./types");

// Braces matter: a function returned from beforeEach is run as teardown, and mockReset returns the mock.
beforeEach(() => {
  invoke.mockReset();
});

describe("tauriIpc", () => {
  it("passes command names and camelCase arguments the backend expects", async () => {
    invoke.mockResolvedValue(undefined);
    await tauriIpc.projectOpen("/a");
    await tauriIpc.projectClose("id1");
    await tauriIpc.settingsLoad();
    await tauriIpc.settingsLoad("id1");
    await tauriIpc.appStateLoad();
    await tauriIpc.projectSave("id1", projectState());
    await tauriIpc.appStateSave(session);
    await tauriIpc.recentProjects();
    await tauriIpc.windowCloseReady();
    expect(invoke.mock.calls).toEqual([
      ["project_open", { path: "/a" }],
      ["project_close", { id: "id1" }],
      ["settings_load", { id: null }],
      ["settings_load", { id: "id1" }],
      ["app_state_load", undefined],
      ["project_save", { id: "id1", state: projectState() }],
      ["app_state_save", { session }],
      ["recent_projects", undefined],
      ["window_close_ready", undefined],
    ]);
  });

  it("writes global settings with a patch and the baseline; a refusal arrives as Changed (AC-M9-03)", async () => {
    invoke.mockResolvedValueOnce(undefined);
    await tauriIpc.settingsWriteGlobal([{ key: "jira.url", value: "https://a.example" }], "ab12");
    expect(invoke).toHaveBeenLastCalledWith("settings_write_global", {
      patch: [{ key: "jira.url", value: "https://a.example" }],
      baseline: "ab12",
    });
    invoke.mockRejectedValueOnce({ kind: "Changed", message: "settings.json changed on disk" });
    const err = await tauriIpc
      .settingsWriteGlobal([{ key: "claude.autoStart", value: false }], null)
      .catch((e: unknown) => e);
    expect(toIpcError(err).kind).toBe("Changed");
  });

  it("writes a project's settings with its id, the patch and the baseline (D-103)", async () => {
    invoke.mockResolvedValueOnce("v2");
    await expect(
      tauriIpc.settingsWriteProject(
        "p1",
        [{ key: "workspace.github.showOwner", value: false }],
        "v1",
      ),
    ).resolves.toBe("v2");
    expect(invoke).toHaveBeenLastCalledWith("settings_write_project", {
      id: "p1",
      patch: [{ key: "workspace.github.showOwner", value: false }],
      baseline: "v1",
    });
  });

  it("shares a project's keys and its .gitignore exception with the shown text (Q2, D-147)", async () => {
    invoke.mockResolvedValue("v3");
    await tauriIpc.settingsShareProject("p1", ["jira.url"], "v2");
    expect(invoke).toHaveBeenLastCalledWith("settings_share_project", {
      id: "p1",
      keys: ["jira.url"],
      baseline: "v2",
    });
    await tauriIpc.projectGitignoreShare("p1", "*\n");
    expect(invoke).toHaveBeenLastCalledWith("project_gitignore_share", {
      id: "p1",
      current: "*\n",
    });
    await tauriIpc.projectLayoutShare("p1", ["decisions"], "*\n");
    expect(invoke).toHaveBeenLastCalledWith("project_layout_share", {
      id: "p1",
      shared: ["decisions"],
      current: "*\n",
    });
  });

  it("asks where the settings files are and shows one of them (SET-05)", async () => {
    invoke.mockResolvedValue({ global: null, project: null, shared: null });
    await tauriIpc.settingsFiles("p1");
    expect(invoke).toHaveBeenLastCalledWith("settings_files", { id: "p1" });
    await tauriIpc.settingsFiles();
    expect(invoke).toHaveBeenLastCalledWith("settings_files", { id: null });
    invoke.mockResolvedValue(undefined);
    await tauriIpc.settingsReveal("global");
    expect(invoke).toHaveBeenLastCalledWith("settings_reveal", { which: "global", id: null });
    await tauriIpc.settingsReveal("shared", "p1");
    expect(invoke).toHaveBeenLastCalledWith("settings_reveal", { which: "shared", id: "p1" });
  });

  it("reads, customizes, resets, shows and renders the initialization prompt (TASK-000072)", async () => {
    invoke.mockResolvedValue(undefined);
    await tauriIpc.initPromptStatus();
    await tauriIpc.initPromptCustomize();
    await tauriIpc.initPromptReset();
    await tauriIpc.initPromptReveal();
    await tauriIpc.initPromptRender("p1");
    expect(invoke.mock.calls).toEqual([
      ["init_prompt_status", undefined],
      ["init_prompt_customize", undefined],
      ["init_prompt_reset", undefined],
      ["init_prompt_reveal", undefined],
      ["init_prompt_render", { id: "p1" }],
    ]);
  });

  it("asks for, confirms, takes ownership of, creates the project's AI workspace, dismisses its previous location and initializes its structure (T-M5-01, T-M5-03, T-M5-04, T-M5-05)", async () => {
    invoke.mockResolvedValue(undefined);
    await tauriIpc.aiwsStatus("p1");
    await tauriIpc.aiwsConfirm("p1", "/home/u/ai/p");
    await tauriIpc.aiwsTakeOwnership("p1", "/home/u/ai/p");
    await tauriIpc.aiwsCreate("p1", "/home/u/ai/p");
    await tauriIpc.aiwsDismissPrevious("p1", "/home/u/old");
    await tauriIpc.aiwsInitStructure("p1", "/home/u/ai/p");
    expect(invoke.mock.calls).toEqual([
      ["aiws_status", { id: "p1" }],
      ["aiws_confirm", { id: "p1", path: "/home/u/ai/p" }],
      ["aiws_take_ownership", { id: "p1", path: "/home/u/ai/p" }],
      ["aiws_create", { id: "p1", path: "/home/u/ai/p" }],
      ["aiws_dismiss_previous", { id: "p1", path: "/home/u/old" }],
      ["aiws_init_structure", { id: "p1", path: "/home/u/ai/p" }],
    ]);
  });

  it("answers a decision, commits a proposal and reads and sets the auto mode (T-M6-04)", async () => {
    invoke.mockResolvedValue(undefined);
    const form = { answers: [{ question_id: "keep", option_ids: ["yes"] }], note: "why" };
    const expected = {
      decisionSha256: "a".repeat(64),
      activeVersion: 1,
      activeSha256: "b".repeat(64),
    };
    await tauriIpc.decisionAnswer("p1", "DEC-000012", form, expected);
    await tauriIpc.decisionCommitProposal("p1", "DEC-000013", "c".repeat(64));
    await tauriIpc.decisionAutoStatus("p1");
    await tauriIpc.decisionAutoSet("p1", "normal", 10);
    await tauriIpc.decisionProposalPause("p1", "DEC-000013", "c".repeat(64));
    await tauriIpc.decisionProposalsPaused("p1");
    expect(invoke.mock.calls).toEqual([
      ["decision_answer", { id: "p1", decisionId: "DEC-000012", form, expected }],
      [
        "decision_commit_proposal",
        { id: "p1", decisionId: "DEC-000013", proposalSha256: "c".repeat(64) },
      ],
      ["decision_auto_status", { id: "p1" }],
      ["decision_auto_set", { id: "p1", level: "normal", countdownSeconds: 10 }],
      [
        "decision_proposal_pause",
        { id: "p1", decisionId: "DEC-000013", proposalSha256: "c".repeat(64) },
      ],
      ["decision_proposals_paused", { id: "p1" }],
    ]);
  });

  it("registers the close listener as a channel whose messages call the handler", async () => {
    invoke.mockResolvedValue(undefined);
    const onClose = vi.fn();
    await tauriIpc.windowCloseListen(onClose);
    expect(invoke).toHaveBeenCalledTimes(1);
    const [cmd, args] = invoke.mock.calls[0] as [string, { onClose: FakeChannel }];
    expect(cmd).toBe("window_close_listen");
    expect(args.onClose).toBeInstanceOf(FakeChannel);
    expect(onClose).not.toHaveBeenCalled();
    args.onClose.onmessage("user");
    expect(onClose).toHaveBeenLastCalledWith("user");
    args.onClose.onmessage("sessionEnd");
    expect(onClose).toHaveBeenLastCalledWith("sessionEnd");
    args.onClose.onmessage(null);
    expect(onClose).toHaveBeenLastCalledWith("user");
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("passes the decisions commands' names and arguments, and routes updates from their channel (T-M6-06)", async () => {
    invoke.mockResolvedValue(undefined);
    const onUpdate = vi.fn();
    await tauriIpc.decisionsListen(onUpdate);
    await tauriIpc.decisionsList("p1");
    await tauriIpc.decisionsList("p1", true);
    await tauriIpc.decisionShow("p1", "DEC-000012");
    await tauriIpc.decisionsArchived("p1");
    const [cmd, args] = invoke.mock.calls[0] as [string, { onChange: FakeChannel }];
    expect(cmd).toBe("decisions_listen");
    expect(args.onChange).toBeInstanceOf(FakeChannel);
    expect(invoke.mock.calls.slice(1)).toEqual([
      ["decisions_list", { id: "p1" }],
      ["decisions_list", { id: "p1", fresh: true }],
      ["decision_show", { id: "p1", decisionId: "DEC-000012" }],
      ["decisions_archived", { id: "p1" }],
    ]);
    const update = { id: "p1", summary: { revision: 2, unavailable: null, entries: [] } };
    args.onChange.onmessage(update);
    expect(onUpdate).toHaveBeenCalledWith(update);
  });

  it("passes the task archive and delete commands' names and arguments (TASK-000050)", async () => {
    invoke.mockResolvedValue(undefined);
    await tauriIpc.taskArchive("p1", "TASK-000001");
    await tauriIpc.taskDelete("p1", "TASK-000002", "abc");
    await tauriIpc.taskDelete("p1", "TASK-000003");
    await tauriIpc.tasksArchived("p1");
    expect(invoke.mock.calls).toEqual([
      ["task_archive", { id: "p1", taskId: "TASK-000001" }],
      ["task_delete", { id: "p1", taskId: "TASK-000002", expectedSha256: "abc" }],
      ["task_delete", { id: "p1", taskId: "TASK-000003", expectedSha256: undefined }],
      ["tasks_archived", { id: "p1" }],
    ]);
  });

  it("passes the Decision Inbox window's commands and routes its snapshots (T-M7-06)", async () => {
    invoke.mockResolvedValue(undefined);
    const onChange = vi.fn();
    const projects = [{ id: "s1", name: "my-project", root: "/home/u/my-project" }];
    await tauriIpc.inboxOpen("s1");
    await tauriIpc.inboxOpen(null);
    await tauriIpc.inboxSync(projects, "s1");
    await tauriIpc.inboxListen(onChange);
    await tauriIpc.inboxOptionsSet(true, false);
    await tauriIpc.inboxClose();
    const calls = invoke.mock.calls as [string, Record<string, unknown> | undefined][];
    expect(calls.map(([c]) => c)).toEqual([
      "inbox_open",
      "inbox_open",
      "inbox_sync",
      "inbox_listen",
      "inbox_options_set",
      "inbox_close",
    ]);
    expect(calls[0]![1]).toEqual({ projectId: "s1", decisionId: null });
    expect(calls[1]![1]).toEqual({ projectId: null, decisionId: null });
    expect(calls[2]![1]).toEqual({ projects, active: "s1" });
    expect(calls[4]![1]).toEqual({ alwaysOnTop: true, reopenAtStart: false });
    expect(calls[5]![1]).toBeUndefined();
    const channel = (calls[3]![1] as { onChange: FakeChannel }).onChange;
    expect(channel).toBeInstanceOf(FakeChannel);
    const snapshot = {
      projects,
      active: "s1",
      request: null,
      alwaysOnTop: false,
      reopenAtStart: false,
      closeAsked: 0,
    };
    channel.onmessage(snapshot);
    expect(onChange).toHaveBeenCalledWith(snapshot);
  });

  it("passes the Tasks window's commands and routes its snapshots (T-TASK-e)", async () => {
    invoke.mockResolvedValue(undefined);
    const onChange = vi.fn();
    await tauriIpc.tasksWindowOpen("s1");
    await tauriIpc.tasksWindowOpen(null);
    await tauriIpc.tasksWindowListen(onChange);
    await tauriIpc.tasksWindowOptionsSet(false, true);
    await tauriIpc.tasksWindowClose();
    await tauriIpc.tasksWindowOpenTask("s1", "TASK-000003");
    const calls = invoke.mock.calls as [string, Record<string, unknown> | undefined][];
    expect(calls.map(([c]) => c)).toEqual([
      "tasks_window_open",
      "tasks_window_open",
      "tasks_window_listen",
      "tasks_window_options_set",
      "tasks_window_close",
      "tasks_window_open_task",
    ]);
    expect(calls[0]![1]).toEqual({ projectId: "s1" });
    expect(calls[1]![1]).toEqual({ projectId: null });
    expect(calls[3]![1]).toEqual({ alwaysOnTop: false, reopenAtStart: true });
    expect(calls[4]![1]).toBeUndefined();
    expect(calls[5]![1]).toEqual({ projectId: "s1", taskId: "TASK-000003" });
    const channel = (calls[2]![1] as { onChange: FakeChannel }).onChange;
    expect(channel).toBeInstanceOf(FakeChannel);
    const snapshot = {
      projects: [{ id: "s1", name: "p", root: "/p" }],
      active: "s1",
      request: { seq: 1, projectId: "s1", root: null },
      alwaysOnTop: false,
      reopenAtStart: false,
    };
    channel.onmessage(snapshot);
    expect(onChange).toHaveBeenCalledWith(snapshot);
  });

  it("passes the unsent answers and file links between the two windows (T-M7-07)", async () => {
    invoke.mockResolvedValue(undefined);
    const onEvent = vi.fn();
    const drafts = [{ projectId: "s1", decisionId: "DEC-000003", title: "Pick" }];
    await tauriIpc.inboxOpen("s1", "DEC-000003");
    await tauriIpc.inboxMainListen(onEvent);
    await tauriIpc.inboxDrafts(drafts);
    await tauriIpc.inboxOpenFile("s1", "src/a.rs", 12);
    await tauriIpc.inboxOpenSettings("s1");
    const calls = invoke.mock.calls as [string, Record<string, unknown> | undefined][];
    expect(calls.map(([c]) => c)).toEqual([
      "inbox_open",
      "inbox_main_listen",
      "inbox_drafts",
      "inbox_open_file",
      "inbox_open_settings",
    ]);
    expect(calls[0]![1]).toEqual({ projectId: "s1", decisionId: "DEC-000003" });
    expect(calls[2]![1]).toEqual({ drafts });
    expect(calls[3]![1]).toEqual({ projectId: "s1", path: "src/a.rs", line: 12 });
    expect(calls[4]![1]).toEqual({ projectId: "s1" });
    const channel = (calls[1]![1] as { onEvent: FakeChannel }).onEvent;
    expect(channel).toBeInstanceOf(FakeChannel);
    channel.onmessage({ kind: "drafts", drafts });
    expect(onEvent).toHaveBeenCalledWith({ kind: "drafts", drafts });
  });

  it("maps a decision that is not there to a NotFound IpcError (T-M6-06)", async () => {
    invoke.mockRejectedValue({ kind: "NotFound", message: "DEC-000099 does not exist" });
    await expect(tauriIpc.decisionShow("p1", "DEC-000099")).rejects.toMatchObject({
      kind: "NotFound",
      message: "DEC-000099 does not exist",
    });
  });

  it("registers the command-line listener as a channel whose messages carry the folder", async () => {
    invoke.mockResolvedValue(undefined);
    const onOpen = vi.fn();
    await tauriIpc.cliListen(onOpen);
    const [cmd, args] = invoke.mock.calls[0] as [string, { onOpen: FakeChannel }];
    expect(cmd).toBe("cli_listen");
    expect(args.onOpen).toBeInstanceOf(FakeChannel);
    args.onOpen.onmessage("/home/u/p");
    expect(onOpen).toHaveBeenCalledWith("/home/u/p");
  });

  it("passes the terminal commands' names and arguments", async () => {
    invoke.mockResolvedValue(undefined);
    await tauriIpc.ptyWrite("s1", "ls\r");
    await tauriIpc.ptyWriteBinary("s1", new Uint8Array([27, 255]));
    await tauriIpc.ptyResize("s1", 80, 24);
    await tauriIpc.ptyKill("s1");
    await tauriIpc.ptyBusy("s1");
    await tauriIpc.ptyCwd("p1", "s1");
    await tauriIpc.ptyWriteClaude("s1", "/compact");
    await tauriIpc.windowHeartbeat();
    expect(invoke.mock.calls).toEqual([
      ["pty_write", { sessionId: "s1", data: "ls\r" }],
      ["pty_write_binary", { sessionId: "s1", data: [27, 255] }],
      ["pty_resize", { sessionId: "s1", cols: 80, rows: 24 }],
      ["pty_kill", { sessionId: "s1" }],
      ["pty_busy", { sessionId: "s1" }],
      ["pty_cwd", { id: "p1", sessionId: "s1" }],
      ["pty_write_claude", { sessionId: "s1", data: "/compact" }],
      ["window_heartbeat", undefined],
    ]);
    invoke.mockClear();
    await tauriIpc.clipboardRead("primary");
    await tauriIpc.clipboardWrite("clipboard", "x");
    expect(invoke.mock.calls).toEqual([
      ["clipboard_read", { which: "primary" }],
      ["clipboard_write", { which: "clipboard", text: "x" }],
    ]);
  });

  it("passes the file commands' names and arguments (T-M3-01)", async () => {
    invoke.mockResolvedValue(undefined);
    await tauriIpc.fsListDir("p1", "src", true);
    await tauriIpc.fsReadFile("p1", "README.md");
    await tauriIpc.fsReadImage("p1", "logo.png");
    await tauriIpc.fsStat("p1", "");
    expect(invoke.mock.calls).toEqual([
      ["fs_list_dir", { id: "p1", path: "src", showExcluded: true }],
      ["fs_read_file", { id: "p1", path: "README.md", asText: false }],
      ["fs_read_image", { id: "p1", path: "logo.png" }],
      ["fs_stat", { id: "p1", path: "" }],
    ]);
  });

  it("passes the file operations' names and arguments (T-M3-02)", async () => {
    invoke.mockResolvedValue(undefined);
    const baseline = { mtimeNs: "1", size: 2, sha256: "ab" };
    await tauriIpc.fsWriteFile("p1", "a.md", "text", baseline, false);
    await tauriIpc.fsCreateFile("p1", "src", "new.md");
    await tauriIpc.fsCreateDir("p1", "", "docs");
    await tauriIpc.fsRename("p1", "a.md", "a.txt");
    await tauriIpc.fsMove("p1", "a.txt", "src");
    await tauriIpc.fsCopy("p1", "src/a.txt", "docs");
    await tauriIpc.fsDuplicate("p1", "docs");
    await tauriIpc.fsTrash("p1", "docs copy");
    expect(invoke.mock.calls).toEqual([
      [
        "fs_write_file",
        { id: "p1", path: "a.md", content: "text", expected: baseline, force: false },
      ],
      ["fs_create_file", { id: "p1", path: "src", name: "new.md" }],
      ["fs_create_dir", { id: "p1", path: "", name: "docs" }],
      ["fs_rename", { id: "p1", path: "a.md", newName: "a.txt" }],
      ["fs_move", { id: "p1", path: "a.txt", toDir: "src" }],
      ["fs_copy", { id: "p1", path: "src/a.txt", toDir: "docs" }],
      ["fs_duplicate", { id: "p1", path: "docs" }],
      ["fs_trash", { id: "p1", path: "docs copy" }],
    ]);
  });

  it("passes the root of an AI workspace outside the project, and leaves it out for the project (T-M5-02)", async () => {
    invoke.mockResolvedValue(undefined);
    await tauriIpc.fsReadFile("p1", "notes.md", true, "aiWorkspace");
    await tauriIpc.fsWriteFile("p1", "notes.md", "t", null, true, "aiWorkspace");
    await tauriIpc.fsMove("p1", "a.md", "", "aiWorkspace", "project");
    await tauriIpc.fsBackups("p1", "notes.md", "aiWorkspace");
    await tauriIpc.watchSet("p1", [], ["notes.md"], "aiWorkspace");
    await tauriIpc.fsStat("p1", "a.md");
    expect(invoke.mock.calls).toEqual([
      ["fs_read_file", { id: "p1", path: "notes.md", asText: true, root: "aiWorkspace" }],
      [
        "fs_write_file",
        {
          id: "p1",
          path: "notes.md",
          content: "t",
          expected: null,
          force: true,
          root: "aiWorkspace",
        },
      ],
      ["fs_move", { id: "p1", path: "a.md", toDir: "", root: "aiWorkspace", toRoot: "project" }],
      ["fs_backups", { id: "p1", path: "notes.md", root: "aiWorkspace" }],
      ["watch_set", { id: "p1", dirs: [], files: ["notes.md"], root: "aiWorkspace" }],
      ["fs_stat", { id: "p1", path: "a.md" }],
    ]);
    // An absent root is not in the message (undefined is not serialized): the backend takes the project (D-114).
    expect(JSON.stringify(invoke.mock.calls[5]![1])).toBe('{"id":"p1","path":"a.md"}');
  });

  it("lists files and runs a search whose channel routes hit batches, then the end (T-M3-04)", async () => {
    invoke.mockResolvedValue("search-1");
    await tauriIpc.fsListFiles("p1", false);
    expect(invoke.mock.calls[0]).toEqual(["fs_list_files", { id: "p1", showExcluded: false }]);
    const hits: unknown[] = [];
    const done: unknown[] = [];
    const id = await tauriIpc.searchStart("p1", "to*do", true, {
      onHits: (h) => hits.push(...h),
      onDone: (d) => done.push(d),
    });
    expect(id).toBe("search-1");
    const [cmd, args] = invoke.mock.calls[1] as [string, Record<string, unknown>];
    expect(cmd).toBe("search_start");
    expect({ ...args, onHits: undefined }).toEqual({
      id: "p1",
      query: "to*do",
      showExcluded: true,
      scope: "",
      onHits: undefined,
    });
    const channel = args.onHits as FakeChannel;
    const hit = {
      path: "a",
      line: 1,
      column: [0, 2],
      snippet: "to",
      highlights: [],
      cutStart: false,
      cutEnd: false,
    };
    channel.onmessage({ hits: [hit] });
    channel.onmessage({ done: { limited: false, cancelled: false, filesSearched: 1 } });
    expect(hits).toEqual([hit]);
    expect(done).toEqual([{ limited: false, cancelled: false, filesSearched: 1 }]);
    await tauriIpc.searchCancel("search-1");
    expect(invoke.mock.calls[2]).toEqual(["search_cancel", { searchId: "search-1" }]);
    // A folder scope (TASK-000102) is sent as its wire path.
    await tauriIpc.searchStart("p1", "x1", false, { onHits: () => {}, onDone: () => {} }, "src/ui");
    expect(invoke.mock.calls[3]?.[1]).toMatchObject({ scope: "src/ui", query: "x1" });
  });

  it("turns an OutsideRoot rejection into an IpcError of that kind", async () => {
    invoke.mockRejectedValue({ kind: "OutsideRoot", message: "../x is outside the project" });
    await expect(tauriIpc.fsReadFile("p1", "../x")).rejects.toMatchObject({
      kind: "OutsideRoot",
      message: "../x is outside the project",
    });
  });

  it("spawns a terminal with one channel carrying raw output and then the exit", async () => {
    invoke.mockResolvedValue({ sessionId: "s1", cwd: ".", notice: null });
    const data: number[][] = [];
    const exits: unknown[] = [];
    const result = await tauriIpc.ptySpawn("p1", "claude", "src", 100, 30, {
      onData: (b) => data.push([...b]),
      onExit: (e) => exits.push(e),
    });
    expect(result.sessionId).toBe("s1");
    const [cmd, args] = invoke.mock.calls[0] as [string, Record<string, unknown>];
    expect(cmd).toBe("pty_spawn");
    expect({ ...args, onOutput: undefined }).toEqual({
      id: "p1",
      role: "claude",
      cwd: "src",
      cols: 100,
      rows: 30,
      // Never an installer unless the user chose one (T-INV-11).
      install: null,
      // No first prompt unless the user started Claude Code with the initialization line (TASK-000073).
      prompt: null,
      onOutput: undefined,
    });
    const channel = args.onOutput as FakeChannel;
    channel.onmessage(new Uint8Array([104, 105]).buffer);
    channel.onmessage({ exit: { code: 0, signal: null } });
    expect(data).toEqual([[104, 105]]);
    expect(exits).toEqual([{ code: 0, signal: null }]);
  });

  it("rejects with an IpcError carrying the backend kind and message", async () => {
    invoke.mockImplementation(() =>
      Promise.reject({ kind: "NotFound", message: "/a does not exist" }),
    );
    const err: unknown = await tauriIpc.projectOpen("/a").catch((e: unknown) => e);
    expect(err instanceof IpcError).toBe(true);
    const { kind, message } = err as InstanceType<typeof IpcError>;
    expect({ kind, message }).toEqual({ kind: "NotFound", message: "/a does not exist" });
  });
});

describe("toIpcError", () => {
  it("maps unknown kinds and non-object errors to Unknown", () => {
    const weird = toIpcError({ kind: "Weird", message: "m" });
    expect([weird.kind, weird.message]).toEqual(["Unknown", "m"]);
    const plain = toIpcError("plain string");
    expect([plain.kind, plain.message]).toEqual(["Unknown", "plain string"]);
  });
});
