// @vitest-environment node
// Tauri configuration tests.
// AC-M0-01 (window config), AC-M0-06 (CSP, REQ-SEC-07), AC-M1-24 groundwork (REQ-SEC-03: explicit, minimal permissions).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const tauriConf = JSON.parse(read("src-tauri/tauri.conf.json"));
const security = tauriConf.app.security;

type Csp = Record<string, string>;
const tokens = (csp: Csp) => Object.values(csp).flatMap((v) => v.split(/\s+/).filter(Boolean));

// Sources allowed anywhere in a policy. Anything else (remote origins, wildcards) is a violation.
const ALLOWED_PROD = new Set([
  "'self'",
  "'none'",
  "'unsafe-inline'",
  "blob:",
  "data:",
  "ipc:",
  "http://ipc.localhost",
  // The rendered HTML view's sandboxed frame (T-M4-12, D-058); only in frame-src (checked below).
  "kodare-page://localhost",
]);
const ALLOWED_DEV = new Set([...ALLOWED_PROD, "ws://127.0.0.1:1420"]);

describe("main window (AC-M0-01)", () => {
  it("is titled Kodare with the kodare.se background #0b1017", () => {
    const [win] = tauriConf.app.windows;
    expect(win.label).toBe("main");
    expect(win.title).toBe("Kodare");
    expect(win.backgroundColor.toLowerCase()).toBe("#0b1017");
  });

  it("is built by the backend in the effective theme (T-THEME-c)", () => {
    // `create: false`: setup builds it from this entry with the theme's canvas and an initialization script that sets
    // <html data-theme> before the first paint.
    const [win] = tauriConf.app.windows;
    expect(win.create).toBe(false);
    const lib = read("src-tauri/src/lib.rs");
    expect(lib).toMatch(/WebviewWindowBuilder::from_config\(app\.handle\(\), &config\)/);
    expect(lib).toMatch(/\.initialization_script\(theme\.init_script\(\)\)/);
  });
});

describe("content security policy (AC-M0-06, REQ-SEC-07)", () => {
  const csp: Csp = security.csp;
  const devCsp: Csp = security.devCsp;

  it("is defined for production and development", () => {
    expect(csp).toBeTypeOf("object");
    expect(devCsp).toBeTypeOf("object");
  });

  it("production policy contains no remote origins or wildcards", () => {
    expect(tokens(csp).filter((t) => !ALLOWED_PROD.has(t))).toEqual([]);
  });

  it("development policy only adds the local dev server", () => {
    expect(tokens(devCsp).filter((t) => !ALLOWED_DEV.has(t))).toEqual([]);
  });

  it("production scripts are restricted to the app itself", () => {
    expect(csp["script-src"]).toBe("'self'");
  });

  it("falls back to 'self', blocks objects, and frames only the HTML view's project pages", () => {
    for (const policy of [csp, devCsp]) {
      expect(policy["default-src"]).toBe("'self'");
      expect(policy["object-src"]).toBe("'none'");
      expect(policy["frame-src"]).toBe("kodare-page://localhost");
      for (const [directive, value] of Object.entries(policy))
        if (directive !== "frame-src") expect(value, directive).not.toContain("kodare-page");
    }
  });

  it("the HTML view's frame cannot learn the invoke key, and commands answer only Kodare's page (F-T-M4-12-01, -04)", () => {
    // Tauri's own scripts (with the invoke key) run in the main frame only; a script of Kodare's for all frames would
    // hand the key to project pages in the frame.
    const sources = rustFiles().map(rust);
    for (const src of sources) {
      expect(src).not.toMatch(/for_main_frame_only|all_frames/);
      // T-THEME-c: the one initialization script is the theme's (`<html data-theme>`, main frame only, no secret).
      const scripts = src.match(/initialization_script/g)?.length ?? 0;
      const theme = src.match(/\.initialization_script\(theme\.init_script\(\)\)/g)?.length ?? 0;
      expect(scripts).toBe(theme);
    }
    const appearance = rust("src-tauri/src/appearance.rs");
    const script = appearance.slice(appearance.indexOf("pub fn init_script"));
    expect(script.slice(0, script.indexOf("\n    }\n"))).not.toMatch(/__TAURI|invoke|ipc/i);
    expect(rust("src-tauri/src/lib.rs")).toMatch(
      /\.invoke_handler\(nav_guard::app_only\(tauri::generate_handler!\[/,
    );
  });

  it("Tauri's CSP protections are not disabled", () => {
    expect(security.dangerousDisableAssetCspModification).toBeUndefined();
    expect(tauriConf.app.withGlobalTauri ?? false).toBe(false);
    expect(security.freezePrototype).toBe(true);
  });
});

/** Every Rust source file of the app and of its Tauri-free core crate (T-DEC-01), relative to the repo root. */
function rustFiles(): string[] {
  return ["src-tauri/src", "src-tauri/crates"].flatMap((dir) =>
    readdirSync(join(root, dir), { recursive: true })
      .map(String)
      .filter((f) => f.endsWith(".rs"))
      .map((f) => `${dir}/${f}`),
  );
}

/** Rust source without comments, so commented-out entries are not counted (F-T-M2-08-04). */
const rust = (p: string) =>
  read(p)
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "");
const listed = (block: string | undefined, item: RegExp) =>
  [...(block ?? "").matchAll(item)].map((m) => m[1]!);

/** Commands registered in `generate_handler!` (src-tauri/src/lib.rs). */
const APP_COMMANDS = listed(
  /generate_handler!\[([\s\S]*?)\]/.exec(rust("src-tauri/src/lib.rs"))?.[1],
  /(\w+)\s*(?:,|$)/g,
);

describe("permissions (REQ-SEC-03)", () => {
  it("every registered command is gated: build.rs lists exactly the commands of generate_handler!", () => {
    const build = rust("src-tauri/build.rs");
    const manifest = listed(/COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/.exec(build)?.[1], /"(\w+)"/g);
    expect(APP_COMMANDS.length).toBeGreaterThan(10);
    expect([...manifest].sort()).toEqual([...APP_COMMANDS].sort());
    // The list must actually be handed to tauri-build as the app manifest (F-T-M2-08-01).
    expect(build).toMatch(
      /\.app_manifest\(\s*tauri_build::AppManifest::new\(\)\s*\.commands\(COMMANDS\)/,
    );
  });

  it("the decisions channel is kept per webview: a page load clears only its own (T-M7-06)", () => {
    const lib = rust("src-tauri/src/lib.rs");
    const pageLoad = lib.slice(lib.indexOf(".on_page_load"), lib.indexOf(".invoke_handler"));
    expect(pageLoad).toContain(
      "webview.state::<decisions::Decisions>().page_loading(webview.label());",
    );
    expect(rust("src-tauri/src/decisions/mod.rs")).toMatch(
      /decisions\.listeners\.listen\(webview\.label\(\), on_change\)/,
    );
  });

  it("grants apply to the main webview only, not to other webviews in the main window (F-T-M2-08-02)", () => {
    const main = fileCaps.find((c) => c.identifier === "default") as Capability & {
      webviews?: string[];
      windows?: string[];
    };
    expect(main.webviews).toEqual(["main"]);
    expect(main.windows).toBeUndefined();
  });

  // The complete set of permissions the webview may use, written out by hand rather than derived from the code
  // (F-M2-T-07). Changing it is a security-boundary decision: justify each entry here, next to it, and record the
  // decision.
  const CORE_PERMISSIONS = [
    "core:window:allow-title",
    "core:window:allow-is-fullscreen",
    "core:window:allow-set-fullscreen",
    "dialog:allow-open",
  ];
  // The application's own commands (build.rs AppManifest; F-T-M2-05-05, D-024).
  const APP_PERMISSIONS = [
    "allow-project-open",
    "allow-project-save",
    "allow-project-close",
    "allow-app-state-load",
    "allow-app-state-save",
    // T-INV-57 (UX-03): which of the backend's own recent folders still exist; no path argument, nothing written.
    "allow-recent-projects",
    // TASK-000087: whether the setup guide is offered at start, and that it was finished or skipped.
    "allow-guide-status",
    "allow-guide-done",
    "allow-settings-load",
    "allow-settings-set-font-size",
    "allow-settings-write-global",
    "allow-settings-write-project", // D-103: display keys of the project's .kodare/settings.json only
    // T-THEME-c: the effective light/dark theme now and on every change, over this page's channel (no argument but
    // the channel; nothing is written).
    "allow-appearance-listen",
    "allow-settings-share-project", // T-P10-06 (Q2, D-147): moves shareable keys from settings.json to config.json
    // T-INV-55 (SET-05): the settings files' paths (read only), and showing one of the three fixed files in the file
    // manager (no path from the page, nothing is opened or run).
    "allow-settings-files",
    "allow-settings-reveal",
    "allow-project-gitignore-share", // T-P10-06 (Q2, D-147): adds the config.json exception after a preview
    "allow-project-layout-share", // TASK-000078: the Kodare layout shares chosen items of .kodare/ in Git
    "allow-init-status", // TASK-000073: the initialization status (read only)
    "allow-init-delivered", // TASK-000073: running + the Activity row after a delivery the user confirmed
    "allow-rebuild-prompt-render", // TASK-000083: renders the rebuild prompt into .kodare/prompts/ (nothing sent)
    "allow-git-status",
    "allow-git-diff",
    "allow-git-blame", // D-097: inline blame, guarded as git_diff
    "allow-git-commit", // T-INV-44: one commit's message and changed files (read-only; a checked hash, no path)
    // T-INV-36: one file's change in a commit (a checked hash; the path only named to Git as a literal pathspec of
    // the commit's trees, no file opened) and a project file's or folder's history (guarded as git_diff).
    "allow-git-commit-diff",
    "allow-git-history",
    // T-UX-02 (D-195): the repository's worktrees; a worktree outside the project revealed, only
    // one `git worktree list` names now whose own `.git` claims it, every path guarded under it.
    "allow-git-worktrees",
    "allow-git-worktree-reveal",
    // T-CHG-13 (D-098): GitHub through the user's gh; reply / resolve post on GitHub, on a click only.
    "allow-github-inbox",
    "allow-github-pr",
    "allow-github-reply",
    "allow-github-resolve",
    // T-INV-40 (DEC-000014 `pr_comment`): a conversation comment on a pull request, after its preview, one request.
    "allow-github-comment",
    // T-INV-39 (DEC-000014): notifications marked as read on GitHub, on a click only, one request each; "all" only
    // for the project's own repositories.
    "allow-github-mark-read",
    "allow-github-mark-all-read",
    // TASK-000031: the github.com repositories of the Git repositories under the project, for its settings; reads
    // remotes only (no `gh`, nothing sent).
    "allow-github-repositories",
    "allow-activity-read",
    "allow-changelog-read",
    "allow-statusline-status",
    "allow-usage-read",
    "allow-statusline-install",
    "allow-statusline-uninstall",
    // TASK-000072 (REQ-INIT-02/03): the initialization prompt's source — the bundled one or the user's copy in
    // Kodare's own config folder (`prompts/workspace-init.md`): its status, Customize (created only when missing),
    // Reset (the copy moved aside, never deleted), shown in the file manager; and rendering it into the project's
    // `.kodare/prompts/workspace-init.md` (the only file it writes there).
    "allow-init-prompt-status",
    "allow-init-prompt-customize",
    "allow-init-prompt-reset",
    "allow-init-prompt-reveal",
    "allow-init-prompt-render",
    "allow-claude-info",
    "allow-claude-test",
    "allow-agents-list",
    "allow-jira-token-set",
    "allow-jira-token-delete",
    "allow-jira-token-status",
    "allow-jira-site-confirm", // T-SAFE-06 (J4): confirms the site a project's file names; the host is compared only
    "allow-project-trust-status", // T-TRUST-01 (D-135): whether the user trusts the project (UUID + canonical root)
    "allow-project-trust-set", // T-TRUST-01 (D-135): trust / revoke in Kodare's own project-trust.json, on the user's click
    "allow-terminal-gate-status", // T-INV-11 (SEC-07): whether a project's terminals may start (trusted, known, started)
    "allow-terminal-gate-start", // T-INV-11: "Start terminals" for this session only, on the user's click
    "allow-ai-tool-status", // T-INV-11 (D-023 amended): whether Claude Code is found; never installs anything
    "allow-jira-search",
    "allow-jira-test",
    "allow-jira-issue",
    "allow-jira-comments", // T-INV-41: "Load older comments", a read
    "allow-jira-transitions",
    "allow-jira-transition",
    "allow-jira-comment", // T-CHG-14, T-SAFE-04: posts a comment on Jira once, after its preview
    "allow-jira-comment-preview", // T-SAFE-04: the comment as the issue will show it; no request
    "allow-window-close-listen",
    "allow-window-close-ready",
    "allow-window-close-hold", // T-M4-06: the close waits while the user is asked
    "allow-window-close-cancel", // T-M4-06: the user cancelled the close
    "allow-window-heartbeat", // T-SAFE-01, J2: a held close is forced only after the page stopped responding
    "allow-cli-listen",
    "allow-clipboard-read",
    "allow-clipboard-write",
    "allow-pty-spawn",
    "allow-pty-write",
    "allow-pty-write-binary",
    "allow-pty-write-claude", // T-SAFE-02: Kodare's own lines, written only while Claude Code is the foreground program
    "allow-pty-resize",
    "allow-pty-kill",
    "allow-pty-busy",
    "allow-pty-cwd",
    "allow-pty-status", // batched terminal status (F-M2-A-02, D-024)
    // TASK-000117: the Documents window's terminals of the closing projects, for the close question about running jobs.
    "allow-pty-documents-status",
    "allow-pty-ack", // output flow control (AC-M2-11, F-M2-T-02)
    // Files: project id + relative path only, through the path guard (T-M3-01, AC-M3-09).
    "allow-fs-list-dir",
    "allow-fs-read-file",
    "allow-fs-read-image",
    "allow-fs-stat",
    "allow-fs-write-file", // T-M3-02: save, create, rename, move, copy, duplicate, trash — all guarded
    "allow-fs-create-file",
    "allow-fs-create-dir",
    "allow-worklog-ensure",
    "allow-worklog-resume-line", // TASK-000106: "Resume anyway" types the resume line named from the AI workspace now
    "allow-aiws-status", // T-M5-01: the effective AI workspace and its state (nothing created)
    "allow-managed-block-plan", // TASK-000069: a managed block's install planned on given text (no file access)
    "allow-aiws-confirm", // T-M5-01 (D-112): records a confirmed outside path in Kodare's own aiws-trust.json
    "allow-aiws-take-ownership", // T-M5-03: rewrites only <aiws>/.kodare/owner.json, on the user's explicit action
    "allow-aiws-create", // T-M5-04: creates the missing AI workspace (+ parents) and its owner marker, on the user's action
    "allow-aiws-dismiss-previous", // T-M5-04 (D-119): forgets the previous location in Kodare's aiws-locations.json
    "allow-aiws-init-structure", // T-M5-05: creates the missing standard folders and templates (create-only) in an `ok` AI workspace, on the user's action
    "allow-decisions-listen", // T-M6-06: derived decisions summaries over a Channel (no event permission)
    "allow-decisions-list", // T-M6-06: a project's decisions summary (id only; read-only, derived in the backend)
    "allow-decision-show", // T-M6-06: one decision in full (id + a checked DEC-NNNNNN; read-only)
    "allow-decisions-archived", // T-INV-50: the archived decisions for History (id only; read-only, derived in the backend)
    // T-TASK-c (D-200): the project's tasks, derived in the backend from <aiws>/tasks/ (read-only), over a Channel.
    "allow-tasks-listen",
    "allow-tasks-list",
    "allow-task-show",
    // T-TASK-c: the user's changes to a task file in <aiws>/tasks/, through the AI workspace's write gate: fields (with
    // the version read), status, a comment, quick-add (the only one that may create tasks/) and the backlog's order
    // (backlog.yaml only). Every change is validated and logged in the task as `user`.
    "allow-task-update",
    "allow-task-set-status",
    "allow-task-reorder",
    "allow-task-comment",
    "allow-task-create",
    // TASK-000050: a done task moved unchanged into <aiws>/tasks/archive/<year>/, and a task deleted after the user's
    // confirmation (its ID recorded in tasks/deleted.yaml, the version confirmed checked), through the same write gate;
    // the archived tasks read (id only; read-only, derived in the backend).
    "allow-task-archive",
    "allow-task-delete",
    "allow-tasks-archived",
    "allow-fs-backups",
    "allow-fs-editorconfig", // T-INV-77: the .editorconfig rules for a document (id + relative path, read-only, bounded)
    "allow-page-token",
    "allow-page-open-external",
    "allow-fs-backup-read",
    "allow-drafts-write", // T-P10-03 (J12): opt-in drafts of unsaved documents, in Kodare's private state folder
    "allow-drafts-list",
    "allow-drafts-delete",
    "allow-drafts-clear",
    "allow-run-status", // T-INV-16: how the last run or page ended, told once; whether drafts were offered
    "allow-run-unsaved-lost", // T-INV-16: the number of unsaved documents a session end loses (a count only)
    "allow-run-drafts-offered", // T-INV-16 (DEC-000015): drafts were offered once; an empty file in the state folder
    "allow-fs-rename",
    "allow-fs-trash",
    "allow-fs-move",
    "allow-fs-copy",
    "allow-fs-duplicate",
    "allow-fs-list-files", // T-M3-04: Ctrl+P list and content search (id only; the backend walks from the root)
    "allow-search-start",
    "allow-search-cancel",
    "allow-drop-listen", // T-M3-03: external drops through a backend-held token
    "allow-drop-discard",
    "allow-fs-import-drop",
    "allow-reveal-in-file-manager", // T-M3-06: FileManager1.ShowItems over D-Bus, no process spawned
    "allow-terminal-cd", // T-M3-06: `cd` into the idle lower terminal, path guarded and checked in Rust
    "allow-open-url", // T-M3-09: http(s) / mailto links from a preview, after a click (scheme checked in Rust)
    "allow-watch-listen", // T-M4-02: file changes over a Channel (no event permission)
    "allow-watch-set", // T-M4-02: watch set of a project, every path guarded
    "allow-diagnostics-log", // REQ-DIAG-01: an unhandled window error into Kodare's own local log (redacted)
    "allow-diagnostics-report", // REQ-DIAG-01: the redacted text "Copy diagnostics" shows; nothing is sent
    // T-INV-27 (DEC-000016 `update_notice`): one GET of the fixed https://kodare.app/latest.json (no identifiers; the
    // automatic one only while `updates.check` is on, at most once a day — the backend reads the setting itself).
    "allow-update-check",
    // T-M6-04: a new answer file in <aiws>/decisions/, created exclusively through the write gate, on the user's
    // confirmed save — or, in auto mode, Claude's proposal after the countdown; never an existing file changed.
    "allow-decision-answer",
    "allow-decision-commit-proposal",
    "allow-decision-auto-status", // D-166: the auto level from Kodare's own decisions-auto.json
    "allow-decision-auto-set", // D-166: the auto level, set only in Kodare's UI (Settings › Project)
    // T-M7-04 (F-M6-02): the user's pause of a proposal's countdown, kept in Kodare's own decisions-paused.json; the
    // commit refuses a paused proposal. Adds a pause only (never lifts one).
    "allow-decision-proposal-pause",
    "allow-decision-proposals-paused",
    // D-187 (as approved, T-M7-07): a new pending decision on the desktop while no Kodare window is focused — the ID,
    // its title as plain text and the project's name, through the session bus's notification service; nothing else.
    "allow-decision-desktop-notify",
    // T-INV-19: that Claude Code asks or waits in a project, on the desktop while no Kodare window is focused (opt-in,
    // `claude.notifyWaiting`) — fixed words and the project's name as plain text, at most one per project per 30 s.
    "allow-claude-waiting-notify",
    // T-M7-06: opens (or focuses) the Decision Inbox window; the project only selects what it shows.
    "allow-inbox-open",
    // T-M7-06: the open projects' ids, tab names and roots and the active tab, for the Inbox window to follow (no
    // path is used for anything but matching a `--decisions <dir>` request).
    "allow-inbox-sync",
    // T-M7-07: the Inbox window's unsent answers (decision ids and titles, for the close question) and the project
    // files its decisions link to, which this window opens in Documents through its own path guard.
    "allow-inbox-main-listen",
    // T-TASK-e: opens (or focuses) the Tasks window; the project only selects what it shows (it follows the projects
    // `inbox_sync` reports).
    "allow-tasks-window-open",
    // TASK-000090: opens (or focuses) the Documents window.
    "allow-documents-window-open",
    // TASK-000090: a message for the Documents window's page (an open request, a tab moved there with its unsaved
    // text), relayed whole for an open project only; the window checks it and reads through its own path guard.
    "allow-documents-window-send",
    // TASK-000090: the panel's tab ids per project, so the window opens a document where it is.
    "allow-documents-window-panel-tabs",
    // TASK-000090: the window's tabs (ids, paths, unsaved or not) and its messages (a tab moved to the panel).
    "allow-documents-window-main-listen",
    // TASK-000090: before projects or Kodare close, the window's unsaved documents come back to the panel, where the
    // close questions ask about them.
    "allow-documents-window-return",
  ];
  const EXPECTED_PERMISSIONS = [...CORE_PERMISSIONS, ...APP_PERMISSIONS];
  // The Decision Inbox window's own capability (T-M7-06, ADR-0001 least privilege): only reading and answering
  // decisions, auto mode's countdown and pause, the error log, and its own window commands. No core window, dialog,
  // file, terminal, settings, network or close-flow permission.
  const INBOX_PERMISSIONS = [
    "allow-decisions-listen", // its own channel, per webview (T-M7-06 fixed the single shared channel)
    "allow-decisions-list",
    "allow-decision-show",
    "allow-decisions-archived", // History's archived decisions, read only (T-INV-50)
    "allow-decision-answer", // the confirmed answer, through the same write gate as the main window
    "allow-decision-commit-proposal", // auto mode's commit after the countdown (the backend writes one answer)
    "allow-decision-auto-status", // the level, read only (it is set in the main window's Settings)
    "allow-decision-proposal-pause", // the user stepped in: kept in Kodare's config, shared with the main window
    "allow-decision-proposals-paused",
    "allow-diagnostics-log", // an unhandled error of this page into Kodare's local log (redacted)
    "allow-inbox-listen", // the open projects, open requests and its options over a Channel
    "allow-inbox-options-set", // "Always on top" and "Open at start", applied and saved by the backend
    "allow-inbox-close", // Ctrl+W closes this window only
    // T-M7-07: which decisions hold an unsent answer (ids and titles only), so closing this window or Kodare asks
    // first; nothing is written.
    "allow-inbox-drafts",
    // T-M7-07: a file link in a decision, handed to the main window's Documents. The backend accepts only an open
    // project and a relative path inside it; the main window reads it through its path guard. This window itself
    // still reads no file.
    "allow-inbox-open-file",
    // T-INV-48: the auto mode chip opens Settings › Project › Decisions in the main window (an open project only);
    // the level is still changed there only, and this window still has no settings permission.
    "allow-inbox-open-settings",
    // T-THEME-c: the effective light/dark theme over its own channel, so this window follows Settings and the desktop
    // without any settings permission (read only; the setting is changed in the main window).
    "allow-appearance-listen",
  ];

  // The Tasks window's own capability (T-TASK-e, ADR-0001 least privilege): reading the tasks, the board's two changes
  // (status, backlog order), a task's fields and comments in its task pane (TASK-000053, D-249), the error log, the
  // theme and its own window commands. No task creation, no file, terminal, settings, network or core window
  // permission.
  const TASKS_WINDOW_PERMISSIONS = [
    "allow-tasks-listen", // its own channel, per webview (T-TASK-c)
    "allow-tasks-list",
    "allow-task-show",
    // A card dropped on another column: the status, through the same write gate and logged as `user`.
    "allow-task-set-status",
    // A card dropped elsewhere in Todo: only backlog.yaml is written.
    "allow-task-reorder",
    // The task pane (TaskView, TASK-000053): a task's fields saved against its hash, and a comment appended to its log,
    // both through the same write gate and logged as `user`, as in the main window's task document.
    "allow-task-update",
    "allow-task-comment",
    // TASK-000050: the task document's Archive and Delete… (after a confirmation), through the same write gate.
    "allow-task-archive",
    "allow-task-delete",
    "allow-diagnostics-log", // an unhandled error of this page into Kodare's local log (redacted)
    "allow-tasks-window-listen", // the open projects, open requests and its options over a Channel
    "allow-tasks-window-options-set", // "Always on top" and "Open at start", applied and saved by the backend
    "allow-tasks-window-close", // Ctrl+W closes this window only
    // A card's task opened as its document in the main window: an open project and a well-formed task ID only.
    "allow-tasks-window-open-task",
    // T-THEME-c: the effective light/dark theme over its own channel (read only).
    "allow-appearance-listen",
  ];

  // The Documents window's own capability (TASK-000090, ADR-0001 least privilege): the Documents panel's commands for
  // its file tabs, through the same registry and path guard, its own window commands and its own terminal (TASK-000100).
  // No main-window terminals, Explorer file operations, settings writes, trust changes, decisions, tasks, network or
  // core window permission.
  const DOCUMENTS_WINDOW_PERMISSIONS = [
    // A file tab's read and save (baseline-checked, backed up), its image bytes, as in the panel.
    "allow-fs-read-file",
    "allow-fs-read-image",
    "allow-fs-write-file",
    "allow-fs-list-dir", // the save dialog's folders (Save as… of an untitled document)
    "allow-fs-editorconfig", // the whitespace rules applied on save, the indentation in Edit
    "allow-fs-backups", // Restore backup…
    "allow-fs-backup-read",
    // The HTML view (T-M4-12): a page token for the sandboxed frame, and "Open in browser"; the CSP and sandbox are
    // the same as in the panel.
    "allow-page-token",
    "allow-page-open-external",
    "allow-open-url", // a link in a Markdown preview, through the same allow-list as in the panel
    "allow-clipboard-write", // Copy path, a commit's hash
    "allow-reveal-in-file-manager",
    // The read-only Git views of a file tab: its diff, the inline blame, a commit, a history.
    "allow-git-diff",
    "allow-git-blame",
    "allow-git-commit",
    "allow-git-commit-diff",
    "allow-git-history",
    // Drafts of its unsaved documents (J12, D-144) while `documents.keepDrafts` is on; the main window offers them.
    "allow-drafts-write",
    "allow-drafts-delete",
    "allow-settings-load", // the editor's settings and keys, read only
    "allow-project-trust-status", // an HTML page runs without its gate in a trusted project; trust is set elsewhere
    "allow-diagnostics-log", // an unhandled error of this page into Kodare's local log (redacted)
    "allow-appearance-listen", // the theme and the editor's font (read only)
    "allow-documents-window-listen", // its state, the main window's messages and hand-back requests
    "allow-documents-window-watch-listen", // the watcher's change batches for its open files
    "allow-documents-window-tabs", // its tabs per project (ids, paths, unsaved or not)
    "allow-documents-window-to-main", // a tab moved to the panel, an open of a document open there
    "allow-documents-window-returned", // its unsaved documents handed back before a project closes
    "allow-documents-window-options-set", // "Always on top" and "Open at start"
    "allow-documents-window-close", // closes this window only (after its own questions)
    // Its terminal pane (TASK-000100, DEC-000049): whether it shows and its height in app.json, and a shell per
    // project through its own commands, which reach only the Documents window's sessions (never the main window's
    // terminals, even with a session id); the `cd` that follows the document is typed only at an idle prompt.
    "allow-documents-window-terminal-set",
    "allow-documents-terminal-spawn", // a plain shell behind the same terminal gate and start-directory check
    "allow-documents-terminal-write",
    "allow-documents-terminal-write-binary",
    "allow-documents-terminal-resize",
    "allow-documents-terminal-ack",
    "allow-documents-terminal-kill",
    "allow-documents-terminal-status",
    "allow-documents-terminal-cd", // guarded folder, quoted, idle shell only (as terminal_cd)
    "allow-clipboard-read", // pasting into its terminal
    "allow-fs-stat", // TASK-000117: Ctrl+click on a path in its terminal's output opens it only when it is a project file
  ];

  it("each registered command is granted, and each granted app permission names a registered command", () => {
    // Cross-check only: the expected set itself is the literal list above.
    expect(APP_PERMISSIONS).toHaveLength(166);
    // Every command is granted to one of the four windows; a secondary window's own commands to it only.
    const granted = new Set([
      ...APP_PERMISSIONS,
      ...INBOX_PERMISSIONS,
      ...TASKS_WINDOW_PERMISSIONS,
      ...DOCUMENTS_WINDOW_PERMISSIONS,
    ]);
    expect(APP_COMMANDS.map((c) => `allow-${c.replaceAll("_", "-")}`).sort()).toEqual(
      [...granted].sort(),
    );
  });

  type Capability = {
    identifier: string;
    permissions: (string | { identifier: string })[];
    remote?: unknown;
  };
  const fileCaps: Capability[] = readdirSync(join(root, "src-tauri/capabilities")).map((f) =>
    JSON.parse(read(`src-tauri/capabilities/${f}`)),
  );
  const inlineCaps: Capability[] = (security.capabilities ?? []).filter(
    (c: unknown) => typeof c === "object",
  );
  const allCaps = [...fileCaps, ...inlineCaps];
  const permissionIds = (c: Capability) =>
    c.permissions.map((p) => (typeof p === "string" ? p : p.identifier));

  it("grants exactly the documented permissions, across file and inline capabilities", () => {
    expect(inlineCaps).toEqual([]);
    expect(fileCaps.map((c) => c.identifier).sort()).toEqual([
      "decisions-window",
      "default",
      "documents-window",
      "tasks-window",
    ]);
    const main = fileCaps.find((c) => c.identifier === "default")!;
    expect(permissionIds(main).sort()).toEqual([...EXPECTED_PERMISSIONS].sort());
    const inbox = fileCaps.find((c) => c.identifier === "decisions-window")!;
    expect(permissionIds(inbox).sort()).toEqual([...INBOX_PERMISSIONS].sort());
    const tasksWindow = fileCaps.find((c) => c.identifier === "tasks-window")!;
    expect(permissionIds(tasksWindow).sort()).toEqual([...TASKS_WINDOW_PERMISSIONS].sort());
    const documentsWindow = fileCaps.find((c) => c.identifier === "documents-window")!;
    expect(permissionIds(documentsWindow).sort()).toEqual([...DOCUMENTS_WINDOW_PERMISSIONS].sort());
  });

  it("the Documents window's capability applies to its webview only and grants nothing beyond its documents (TASK-000090)", () => {
    const cap = fileCaps.find((c) => c.identifier === "documents-window") as Capability & {
      webviews?: string[];
      windows?: string[];
    };
    expect(cap.webviews).toEqual(["documents"]);
    expect(cap.windows).toBeUndefined();
    // The label the backend creates the window with, and the page it loads.
    expect(rust("src-tauri/src/documents_window.rs")).toContain(
      'pub const DOCUMENTS_WINDOW: &str = "documents";',
    );
    expect(rust("src-tauri/src/documents_window.rs")).toContain(
      'pub const DOCUMENTS_URL: &str = "index.html?mode=documents";',
    );
    for (const p of permissionIds(cap)) {
      expect(p, p).not.toMatch(/^(core|dialog|fs|shell):/);
      // Its terminal has its own commands (TASK-000100); the main window's terminals are out of reach.
      expect(p, p).not.toMatch(/^allow-pty-|^allow-terminal-/);
    }
    for (const forbidden of [
      "allow-pty-spawn",
      "allow-pty-write",
      "allow-fs-rename",
      "allow-fs-trash",
      "allow-fs-move",
      "allow-fs-create-file",
      "allow-fs-import-drop",
      "allow-watch-set",
      "allow-watch-listen",
      "allow-settings-write-global",
      "allow-settings-write-project",
      "allow-project-trust-set",
      "allow-project-open",
      "allow-drafts-list",
      "allow-drafts-clear",
      "allow-decisions-list",
      "allow-task-create",
      "allow-documents-window-send",
      "allow-documents-window-return",
      "allow-inbox-sync",
      "allow-jira-issue",
      "allow-github-pr",
    ])
      expect(permissionIds(cap)).not.toContain(forbidden);
  });

  it("the Tasks window's capability applies to its webview only and grants nothing beyond the board and the task pane (T-TASK-e)", () => {
    const cap = fileCaps.find((c) => c.identifier === "tasks-window") as Capability & {
      webviews?: string[];
      windows?: string[];
    };
    expect(cap.webviews).toEqual(["tasks"]);
    expect(cap.windows).toBeUndefined();
    // The label the backend creates the window with, and the page it loads.
    expect(rust("src-tauri/src/tasks_window.rs")).toContain(
      'pub const TASKS_WINDOW: &str = "tasks";',
    );
    expect(rust("src-tauri/src/tasks_window.rs")).toContain(
      'pub const TASKS_URL: &str = "index.html?mode=tasks";',
    );
    for (const p of permissionIds(cap)) {
      expect(p, p).toMatch(
        /^allow-(tasks-list$|tasks-listen$|task-show$|task-set-status$|task-reorder$|task-update$|task-comment$|task-archive$|task-delete$|tasks-window-|diagnostics-log$|appearance-listen$)/,
      );
      expect(p, p).not.toMatch(/^(core|dialog|fs|shell):/);
    }
    for (const forbidden of [
      "allow-fs-write-file",
      "allow-fs-read-file",
      "allow-pty-spawn",
      "allow-settings-write-project",
      "allow-project-open",
      "allow-open-url",
      "allow-task-create",
      "allow-tasks-window-open",
      "allow-inbox-sync",
      "allow-inbox-main-listen",
      "allow-decisions-list",
    ])
      expect(permissionIds(cap)).not.toContain(forbidden);
  });

  it("the Decision Inbox window's capability applies to its webview only and grants nothing beyond decisions (T-M7-06)", () => {
    const inbox = fileCaps.find((c) => c.identifier === "decisions-window") as Capability & {
      webviews?: string[];
      windows?: string[];
    };
    expect(inbox.webviews).toEqual(["decisions"]);
    expect(inbox.windows).toBeUndefined();
    // The label the backend creates the window with, and the page it loads.
    expect(rust("src-tauri/src/inbox.rs")).toContain('pub const INBOX_WINDOW: &str = "decisions";');
    expect(rust("src-tauri/src/inbox.rs")).toContain(
      'pub const INBOX_URL: &str = "index.html?mode=inbox";',
    );
    for (const p of permissionIds(inbox)) {
      expect(p, p).toMatch(/^allow-(decisions?-|inbox-|diagnostics-log$|appearance-listen$)/);
      expect(p, p).not.toMatch(/^(core|dialog|fs|shell):/);
    }
    // No file, terminal, settings, project, network or close-flow command (a forged call is refused by the ACL).
    for (const forbidden of [
      "allow-fs-write-file",
      "allow-fs-read-file",
      "allow-pty-spawn",
      "allow-pty-write-claude",
      "allow-settings-write-project",
      "allow-decision-auto-set",
      "allow-project-open",
      "allow-open-url",
      "allow-window-close-ready",
      "allow-inbox-sync",
      "allow-inbox-open",
      "allow-inbox-main-listen",
      "allow-decision-desktop-notify",
      "allow-claude-waiting-notify",
    ])
      expect(permissionIds(inbox)).not.toContain(forbidden);
  });

  it("no capability is exposed to remote origins", () => {
    expect(allCaps.filter((c) => c.remote !== undefined)).toEqual([]);
  });

  it("neither Rust nor JS depends on the fs or shell plugins", () => {
    expect(read("src-tauri/Cargo.toml")).not.toMatch(/tauri-plugin-(fs|shell)/);
    expect(read("package.json")).not.toMatch(/@tauri-apps\/plugin-(fs|shell)/);
  });

  it("the asset protocol stays disabled (the dialog plugin adds picked folders to its scope, D-009)", () => {
    const tauriDep = /^tauri\s*=.*$/m.exec(read("src-tauri/Cargo.toml"))?.[0] ?? "";
    expect(tauriDep).toMatch(/^tauri\s*=/);
    expect(tauriDep).not.toMatch(/protocol-asset/);
    expect(JSON.stringify(security)).not.toMatch(/assetProtocol/);
  });

  it("the fs plugin (a transitive dependency of the dialog plugin) is never registered", () => {
    // D-009: compiled in by tauri-plugin-dialog, but without registration its commands do not exist.
    const rustSources = rustFiles().map(read).join("\n");
    expect(rustSources).not.toMatch(/tauri_plugin_(fs|shell)/);
  });
});

// Request arguments (F-M2-T-09) and the file-command registry review (AC-M3-09), read from the sources: each Rust
// command's parameters (without injected State/AppHandle/Window) against the keys the TypeScript wrapper sends.
interface RustCommand {
  name: string;
  /** camelCase argument name → Rust type */
  params: Map<string, string>;
}

/** Splits `a: X<'_, Y>, b: Z` at top-level commas. */
function splitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of list) {
    if ("<([{".includes(ch)) depth++;
    if (">)]}".includes(ch)) depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else current += ch;
  }
  parts.push(current);
  return parts.map((p) => p.trim()).filter(Boolean);
}

const camel = (snake: string) => snake.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase());
const INJECTED = /^(tauri::)?(State|AppHandle|Window|WebviewWindow|Webview)\b/;

const rustCommands: RustCommand[] = rustFiles().flatMap((f) => {
  const src = rust(f);
  return [
    ...src.matchAll(
      /#\[tauri::command[^\]]*\][\s\S]*?pub\s+(?:async\s+)?fn\s+(\w+)\s*(?:<[^>]*>)?\s*\(/g,
    ),
  ].map((m) => {
    // Parameter list: from the opening parenthesis to its match.
    let depth = 1;
    let i = m.index + m[0].length;
    const start = i;
    for (; depth > 0; i++) {
      if (src[i] === "(") depth++;
      if (src[i] === ")") depth--;
    }
    const params = new Map<string, string>();
    for (const param of splitTopLevel(src.slice(start, i - 1))) {
      const [name, ...type] = param.split(":");
      const t = type.join(":").trim();
      if (!INJECTED.test(t)) params.set(camel(name!.trim()), t);
    }
    return { name: m[1]!, params };
  });
});

/** `call("cmd", { a, b: x })` in src/ipc/commands.ts → cmd → sorted keys. */
const tsCalls = new Map(
  [...read("src/ipc/commands.ts").matchAll(/call(?:<[^>]*>)?\("(\w+)"(?:,\s*\{([^}]*)\})?\)/g)].map(
    (m) => [
      m[1]!,
      splitTopLevel(m[2] ?? "")
        .map((p) => p.split(":")[0]!.trim())
        .sort(),
    ],
  ),
);

describe("command arguments (F-M2-T-09, AC-M3-09)", () => {
  it("finds every registered command in the Rust sources", () => {
    expect(rustCommands.map((c) => c.name).sort()).toEqual([...APP_COMMANDS].sort());
  });

  it("each TypeScript wrapper sends exactly the arguments its Rust command takes", () => {
    for (const command of rustCommands) {
      expect(tsCalls.get(command.name), command.name).toEqual([...command.params.keys()].sort());
    }
  });

  // Besides id + path, an fs command may take only these: a second relative path that is decoded and guarded
  // (`toDir`), a single validated name, the document text, its baseline, flags, and which root the paths are
  // relative to (an enum, never a path: D-114, T-M5-02).
  const FS_EXTRA_PARAMS: Record<string, string> = {
    toDir: "String",
    root: "Option<RootKind>",
    toRoot: "Option<RootKind>",
    token: "String",
    name: "String",
    newName: "String",
    content: "String",
    expected: "Option<ExpectedBaseline>",
    showExcluded: "bool",
    force: "bool",
    asText: "Option<bool>",
    noBackup: "Option<bool>",
  };

  it("every fs command takes a project id and a relative path, and no other path or string", () => {
    const fs = rustCommands.filter((c) => c.name.startsWith("fs_"));
    expect(fs.map((c) => c.name).sort()).toEqual([
      "fs_backup_read",
      "fs_backups",
      "fs_copy",
      "fs_create_dir",
      "fs_create_file",
      "fs_duplicate",
      "fs_editorconfig",
      "fs_import_drop",
      "fs_list_dir",
      "fs_list_files",
      "fs_move",
      "fs_read_file",
      "fs_read_image",
      "fs_rename",
      "fs_stat",
      "fs_trash",
      "fs_write_file",
    ]);
    // Whole-project commands take no path: they always start at the root (AC-M3-09, AC-M3-32).
    // fs_import_drop takes a token and a target folder instead: its sources are recorded by the backend (AC-M3-09).
    const WHOLE_PROJECT = ["fs_list_files", "fs_import_drop"];
    for (const c of fs) {
      expect(c.params.get("id"), c.name).toBe("String");
      expect(c.params.get("path"), c.name).toBe(
        WHOLE_PROJECT.includes(c.name) ? undefined : "String",
      );
      const others = [...c.params].filter(([n]) => n !== "id" && n !== "path");
      for (const [n, t] of others) expect(t, `${c.name}.${n}`).toBe(FS_EXTRA_PARAMS[n]);
    }
    // `toDir` is a path too: it must go through the wire decoder (and then the guard) before use.
    const fsCommands = rust("src-tauri/src/fs/commands.rs") + rust("src-tauri/src/fs/drop.rs");
    const withToDir = fs.filter((c) => c.params.has("toDir")).length;
    expect(fsCommands.match(/let to_dir = relpath::decode\(&to_dir\)\?;/g)).toHaveLength(withToDir);
  });

  it("every *_listen channel is cleared when the page loads (teardown checklist, F-M3-A-08)", () => {
    // A new listen command must be added here and get its `page_loading` in lib.rs.
    const LISTENERS: Record<string, string> = {
      cli_listen: "cli::OpenRequests",
      window_close_listen: "window::CloseCoordinator",
      drop_listen: "fs::drop::Drops",
      watch_listen: "fs::watch::Watches",
      decisions_listen: "decisions::Decisions",
      // T-TASK-c: per webview, as the decisions channel.
      tasks_listen: "tasks::Tasks",
      inbox_listen: "inbox::InboxHub",
      // T-M7-07: the main window's side of the Inbox hub.
      inbox_main_listen: "inbox::InboxHub>().main_loading",
      // T-TASK-e: the Tasks window's projects and options.
      tasks_window_listen: "tasks_window::TasksWindowHub",
      // TASK-000090: the Documents window's state and messages, the main window's side of it, and the window's
      // second watch channel.
      documents_window_listen: "documents_window::DocumentsWindowHub",
      documents_window_main_listen: "documents_window::DocumentsWindowHub>().main_loading",
      documents_window_watch_listen: "fs::watch::Watches>().side_gone",
      // T-THEME-c: the theme's channel, per webview.
      appearance_listen: "appearance::Appearance",
    };
    const listen = rustCommands.filter((c) => c.name.endsWith("_listen")).map((c) => c.name);
    expect(listen.sort()).toEqual(Object.keys(LISTENERS).sort());
    const lib = rust("src-tauri/src/lib.rs");
    const pageLoad = lib.slice(lib.indexOf(".on_page_load"), lib.indexOf(".invoke_handler"));
    for (const state of Object.values(LISTENERS)) {
      const call = state.includes(">().") ? `${state}(` : `${state}>().page_loading(`;
      expect(pageLoad, state).toContain(`webview.state::<${call}`);
    }
  });

  it("watch_set sends every path through the wire decoder and the guard (T-M4-02)", () => {
    const watch = rust("src-tauri/src/fs/watch.rs");
    const command = watch.slice(watch.indexOf("pub async fn watch_set"));
    expect(command).toContain("registry.root(&id)?");
    expect(command).toContain("resolve_watch_set(&root, &dirs, &files)");
    // The root is the guard's selection (T-M5-02): an unusable AI workspace is refused before any path is resolved.
    expect(command).toMatch(
      /guard::select_root\(&project, kind, Access::Read[\s\S]*resolve_watch_set/,
    );
    const resolve = watch.slice(
      watch.indexOf("pub fn resolve_watch_set"),
      watch.indexOf("pub struct Watches"),
    );
    // Both loops (folders, files) decode and guard every wire path (behaviour: tests/watch.rs).
    expect(resolve.match(/relpath::decode\(/g)).toHaveLength(2);
    expect(resolve.match(/guard::resolve_in_root\(root, &rel\)/g)).toHaveLength(2);
  });

  it("every fs command locates its path through the registry and the wire decoder (guard tests: tests/fs.rs)", () => {
    const fsCommands = rust("src-tauri/src/fs/commands.rs");
    expect(fsCommands).toMatch(
      /project: registry\.root\(id\)\?,[\s\S]*?Ok\(\(place, relpath::decode\(path\)\?\)\)/,
    );
    // The root is selected by the guard (D-114): the project's, or the AI workspace only in a usable state.
    expect(fsCommands).toMatch(/guard::select_root\(&self\.project, self\.kind, access/);
    const bodies = fsCommands.split("#[tauri::command]").slice(1);
    // fs_import_drop (fs/drop.rs) is checked below.
    expect(bodies).toHaveLength(
      rustCommands.filter((c) => c.name.startsWith("fs_") && c.name !== "fs_import_drop").length,
    );
    for (const body of bodies) {
      if (body.includes("pub async fn fs_list_files"))
        expect(body).toContain("registry.root(&id)?");
      else expect(body).toContain("locate(&registry, &id, root, &path)?");
      // Move and copy stay within one root (D-116).
      for (const name of ["fs_move", "fs_copy"]) {
        const body = bodies.find((b) => b.includes(`pub async fn ${name}`))!;
        expect(body, name).toContain("same_root(root, to_root)?;");
      }
    }
    const drop = rust("src-tauri/src/fs/drop.rs");
    expect(drop).toMatch(
      /let root = registry\.root\(&id\)\?;\s*let to_dir = relpath::decode\(&to_dir\)\?;/,
    );
    expect(drop).toMatch(/fn import\([\s\S]*?let dest = resolve_in_root\(root, to_dir\)\?;/);
    // Under the root it names (T-M5-07): the AI workspace outside the project through its guard root.
    expect(drop).toContain("select_root(&root, kind, Access::Write");
  });

  it("search commands take a project id (start) or only a search id (cancel) (AC-M3-09 exception)", () => {
    const start = rustCommands.find((c) => c.name === "search_start")!;
    const cancel = rustCommands.find((c) => c.name === "search_cancel")!;
    // `scope`: the folder searched, a wire path inside the project checked by the guard (TASK-000102).
    expect([...start.params.keys()].sort()).toEqual([
      "id",
      "onHits",
      "query",
      "scope",
      "showExcluded",
    ]);
    expect([...cancel.params.keys()]).toEqual(["searchId"]);
  });

  it("outside fs, only project_open (the folder to register), reveal, terminal_cd, watch_set, page_open_external (guarded), git_diff, git_blame and git_history (lexically checked and guarded), git_commit_diff (lexically checked, read from the commit's trees only), git_worktree_reveal (a checked worktree, then guarded), aiws_confirm, aiws_take_ownership, aiws_create, aiws_dismiss_previous and aiws_init_structure (compared only) take a path", () => {
    const withPath = rustCommands
      .filter((c) => !c.name.startsWith("fs_"))
      .filter((c) => [...c.params.keys()].some((n) => /path|dir|file/i.test(n)));
    expect(withPath.map((c) => c.name).sort()).toEqual([
      "aiws_confirm",
      "aiws_create",
      "aiws_dismiss_previous",
      "aiws_init_structure",
      "aiws_take_ownership",
      // TASK-000100: the Documents window's terminal follows a document's folder, guarded as terminal_cd.
      "documents_terminal_cd",
      "git_blame",
      // T-INV-36: a path of the repository, plain components only, named to Git as a `:(top,literal)` pathspec of a
      // commit's trees (no work-tree file is read).
      "git_commit_diff",
      "git_diff",
      // T-INV-36: guarded as git_diff (folders too); empty for the project folder.
      "git_history",
      // T-UX-02: a wire path under a worktree outside the project that `git worktree list` names now and whose own
      // `.git` claims it; guarded under it like a project root.
      "git_worktree_reveal",
      // T-M7-07: lexically checked (relative, inside the project) and handed to the main window, which reads it
      // through the guard like any file it opens.
      "inbox_open_file",
      "page_open_external",
      "project_open",
      "reveal_in_file_manager",
      "terminal_cd",
      "watch_set",
    ]);
    // aiws_confirm (T-M5-01, D-112): the path is only compared with the one the project resolves to now; what is
    // recorded is the backend's own resolution.
    expect([...rustCommands.find((c) => c.name === "aiws_confirm")!.params]).toEqual([
      ["id", "String"],
      ["path", "String"],
    ]);
    expect(rust("src-tauri/crates/kodare-core/src/aiws/mod.rs")).toMatch(
      /if now\.path != path \{[\s\S]*?trust::confirm\(dir, project_id, root, &now\.canonical\)/,
    );
    // Every confirmation records the backend's own resolution, bound to the project's root (RV-05).
    expect(
      [
        ...rust("src-tauri/crates/kodare-core/src/aiws/mod.rs").matchAll(
          /trust::confirm\(([^)]*)\)/g,
        ),
      ].map((m) => m[1]),
    ).toEqual(["dir, project_id, root, &now.canonical", "dir, project_id, root, &now.canonical"]);
    // aiws_take_ownership (T-M5-03): the same comparison; what is written is the backend's own resolution.
    expect([...rustCommands.find((c) => c.name === "aiws_take_ownership")!.params]).toEqual([
      ["id", "String"],
      ["path", "String"],
    ]);
    expect(rust("src-tauri/crates/kodare-core/src/aiws/mod.rs")).toMatch(
      /if now\.path != path \{[\s\S]*?marker::take_ownership\(&now, project_id, root\)/,
    );
    // aiws_create (T-M5-04): the same comparison; what is created is the backend's own resolution.
    // aiws_dismiss_previous (D-119): the path only selects the record's previous location to forget.
    // aiws_init_structure (T-M5-05): the same comparison; what is initialized is the backend's own resolution.
    for (const name of ["aiws_create", "aiws_dismiss_previous", "aiws_init_structure"])
      expect([...rustCommands.find((c) => c.name === name)!.params]).toEqual([
        ["id", "String"],
        ["path", "String"],
      ]);
    expect(rust("src-tauri/src/aiws/mod.rs")).toMatch(
      /let now = current\(root, project_id, path, config_dir, home, "created"\)\?;\s*create::create\(&now, root\)/,
    );
    expect(rust("src-tauri/src/aiws/mod.rs")).toMatch(
      // The write gate (T-M5-06, H9) takes the resolved status, not the path.
      /let now = current\(root, project_id, path, config_dir, home, "created"\)\?;\s*if now\.state == resolve::State::Ok \{\s*lock::gate\(&now, project_id, root\)\.map_err\(lock::Refusal::into_error\)\?;\s*\}\s*let report = init::init_structure\(&now, root\)\?;/,
    );
    expect(rust("src-tauri/crates/kodare-core/src/aiws/location.rs")).toMatch(
      /record\.previous\.as_ref\(\)\.is_none_or\(\|p\| p\.path != path\)/,
    );
    // jira_site_confirm and jira_token_set (T-SAFE-06, J4): the host is only compared with the one the project's site
    // resolves to now; what is confirmed or stored under is the backend's own resolution.
    expect([...rustCommands.find((c) => c.name === "jira_site_confirm")!.params]).toEqual([
      ["projectId", "String"],
      ["host", "String"],
    ]);
    expect(rust("src-tauri/src/jira_site.rs")).toMatch(
      /if now\.host\.as_deref\(\) != Some\(host\) \{[\s\S]*?confirm\(dir, project\.0, project\.1, host\)/,
    );
    expect([...rustCommands.find((c) => c.name === "jira_token_set")!.params]).toEqual([
      ["token", "String"],
      ["host", "String"],
      ["projectId", "Option<String>"],
    ]);
    expect(rust("src-tauri/src/secrets.rs")).toMatch(
      /if let Some\(now\) = site\.host\.as_deref\(\)\.filter\(\|h\| \*h != seen\)[\s\S]*?let host = host_or_refuse\(site\)\?;\s*secrets\s*\.set\(host, token\)/,
    );
    // watch_set: lists of relative paths, each through the guard (checked above).
    expect([...rustCommands.find((c) => c.name === "watch_set")!.params]).toEqual([
      ["id", "String"],
      ["dirs", "Vec<String>"],
      ["files", "Vec<String>"],
      ["root", "Option<RootKind>"],
    ]);
    expect(rust("src-tauri/src/pty/cd.rs")).toMatch(/let dir = resolve_in_root\(root, rel\)\?;/);
    expect(rust("src-tauri/src/pty/documents.rs")).toMatch(
      /let dir = resolve_in_root\(root, rel\)\?;/,
    );
    // page_open_external: a project id and a wire path, decoded and guarded (T-M4-12).
    expect([...rustCommands.find((c) => c.name === "page_open_external")!.params]).toEqual([
      ["id", "String"],
      ["path", "String"],
    ]);
    expect(rust("src-tauri/src/page.rs")).toMatch(/let file = resolve_in_root\(&root, &rel\)\?;/);
    // git_diff: plain relative components only, passed to git as a `:(literal)` pathspec (F14-12).
    expect(rust("src-tauri/src/git.rs")).toMatch(/Component::Normal\(_\)/);
    expect(rust("src-tauri/src/git.rs")).toMatch(/:\(literal\)/);
    // git_history (T-INV-36): the same check and path guard, folders allowed.
    expect(rust("src-tauri/src/git.rs")).toMatch(
      /let \(rel, file\) = guarded_entry\(root, rel\)\?;[\s\S]*:\(literal\)/,
    );
    // git_commit_diff (T-INV-36): plain components only, a `top` literal pathspec.
    expect(rust("src-tauri/src/git.rs")).toMatch(/repo_path\(file\)\?;/);
    expect(rust("src-tauri/src/git.rs")).toMatch(/:\(top,literal\)/);
    // git_blame (D-097): the same check and path guard as git_diff.
    expect(rust("src-tauri/src/git.rs")).toMatch(
      /let guarded = guarded_file\(root, rel\)\?;[\s\S]*blame/,
    );
    expect([...rustCommands.find((c) => c.name === "git_worktree_reveal")!.params]).toEqual([
      ["id", "String"],
      ["worktree", "String"],
      ["path", "String"],
    ]);
    expect(rust("src-tauri/src/worktrees.rs")).toMatch(
      /let base = outside_worktree\(&root, &worktree\)\?;\s*crate::fs::reveal::locate\(&base, &path\)/,
    );
    const reveal = rustCommands.find((c) => c.name === "reveal_in_file_manager")!;
    expect([...reveal.params]).toEqual([
      ["id", "String"],
      ["path", "String"],
      ["root", "Option<RootKind>"],
    ]);
    expect(rust("src-tauri/src/fs/reveal.rs")).toMatch(
      /let entry = resolve_entry\(&root, &rel\)\?;/,
    );
  });
});

describe("settings lists agree between Rust and TypeScript (T-M9-08, F-M9-Q-04)", () => {
  const list = (src: string, name: string) => {
    const body = src.slice(src.indexOf(`pub const ${name}`));
    return [...body.slice(0, body.indexOf("];")).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  };
  it("writable keys and widget ids", () => {
    const settings = rust("src-tauri/crates/kodare-core/src/settings.rs");
    const types = read("src/ipc/types.ts");
    const writable = types.slice(types.indexOf("export type WritableSetting"));
    const tsKeys = [...writable.slice(0, writable.indexOf(";")).matchAll(/"([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(tsKeys).toEqual(list(settings, "WRITABLE"));
    const widgetType = types.slice(types.indexOf("export type WidgetId"));
    const tsIds = [...widgetType.slice(0, widgetType.indexOf(";")).matchAll(/"([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(tsIds).toEqual(list(settings, "WIDGET_IDS"));
    // The default list names every widget once, in the same order, off where the backend's default is off
    // (TASK-000109: the tabs of their own but Tasks and Decisions).
    const defaults = read("src/state/settingsStore.ts");
    const entries = [...defaults.matchAll(/\{ id: "([A-Za-z]+)", visible: (true|false) \}/g)];
    expect(entries.map((m) => m[1])).toEqual(tsIds);
    expect(entries.filter((m) => m[2] === "false").map((m) => m[1])).toEqual(
      list(settings, "WIDGETS_OFF_BY_DEFAULT"),
    );
  });
});

describe("desktop entries offer the Decision Inbox (T-M7-06) and the Tasks window (T-TASK-g)", () => {
  /** The entry's actions: the Decision Inbox and Tasks, each with its Exec line (`exec` the command before it). */
  const actions = (entry: string, exec: string, end = "") => {
    expect(entry).toMatch(/^Actions=decisions;tasks;$/m);
    const section = (id: string) => {
      const from = entry.indexOf(`[Desktop Action ${id}]`);
      expect(from, id).toBeGreaterThan(-1);
      const next = entry.indexOf("[Desktop Action", from + 1);
      return entry.slice(from, next === -1 ? undefined : next);
    };
    const line = (text: string) =>
      new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "m");
    expect(section("decisions")).toMatch(/^Name=Decision Inbox$/m);
    expect(section("decisions")).toMatch(line(`Exec=${exec} --decisions`));
    expect(section("tasks")).toMatch(/^Name=Tasks$/m);
    expect(section("tasks")).toMatch(line(`Exec=${exec} --tasks${end}`));
  };

  it("the RPM and the .deb install the four commands' man pages (TASK-000095)", () => {
    const linux = tauriConf.bundle.linux;
    for (const cmd of ["kodare", "kodare-decision", "kodare-task", "kodare-statusline"]) {
      for (const kind of ["rpm", "deb"] as const)
        expect(linux[kind].files[`/usr/share/man/man1/${cmd}.1`], `${kind} ${cmd}`).toBe(
          `man/${cmd}.1`,
        );
      expect(read(`src-tauri/man/${cmd}.1`)).toMatch(/^\.TH /);
    }
    expect(read("build/install-local.sh")).toContain("src-tauri/man/*.1");
  });

  it("the RPM / .deb / AppImage entry is Kodare's own template, with the actions", () => {
    const linux = tauriConf.bundle.linux;
    expect(linux.rpm.desktopTemplate).toBe("desktop/kodare.desktop");
    expect(linux.deb.desktopTemplate).toBe("desktop/kodare.desktop");
    const template = read("src-tauri/desktop/kodare.desktop");
    // %F: folders from a file manager's "Open With" (TASK-000092); no MimeType, so never a folder's default.
    expect(template).toMatch(/^Exec=\{\{exec\}\} %F$/m);
    expect(template).not.toMatch(/^MimeType=.*inode\/directory/m);
    actions(template, "{{exec}}");
  });

  it("the RPM and the .deb install it as app.kodare.Kodare.desktop, the windows' app id (TASK-000125)", () => {
    // The bundler names it after productName, with no setting for it: build/release.sh renames it in both packages
    // (kodare-repack, built with the other release tools) and checks the result; the AppImage keeps Kodare.desktop.
    expect(`${tauriConf.productName}.desktop`).toBe("Kodare.desktop");
    const release = read("build/release.sh");
    expect(release).toContain("bundler_entry=Kodare.desktop");
    expect(release).toContain(`desktop_entry=${tauriConf.identifier}.desktop`);
    expect(release).toMatch(/-p kodare-decision -p kodare-task \\\n\s+-p kodare-repack/);
    expect(release).toContain(
      '"$target/release/kodare-repack" "$pkg" "/usr/share/applications/$bundler_entry" \\\n' +
        '      "/usr/share/applications/$desktop_entry"',
    );
    expect(release).toContain('echo "$2 still has /usr/share/applications/$bundler_entry"');
    expect(read("src-tauri/Cargo.toml")).toMatch(/^members = \[.*"crates\/kodare-repack"\]$/m);
    // The install test and the local install use the same name; the local install drops its old kodare.desktop.
    const installTest = read("build/install-test.sh");
    expect(installTest).toContain(
      "local desktop=/usr/share/applications/app.kodare.Kodare.desktop",
    );
    expect(installTest).toContain("[ ! -e /usr/share/applications/Kodare.desktop ]");
    const local = read("build/install-local.sh");
    expect(local).toContain('printf \'%s\\n\' "$entry" > "$apps/app.kodare.Kodare.desktop"');
    expect(local).toContain('rm -f "$apps/kodare.desktop"');
  });

  it("the Flatpak / Snap entry and the local install have them too", () => {
    actions(read("flatpak/app.kodare.Kodare.desktop"), "kodare");
    // The Snap rewrites the main Exec line only (every action's line starts `Exec=kodare --`).
    expect(read("snap/snapcraft.yaml")).toContain("'/^Exec=kodare --/!s|^Exec=.*|Exec=kodare %F|'");
    actions(read("build/install-local.sh"), "$dest/kodare", '"');
    expect(read("build/install-local.sh")).toMatch(/^Exec=\$dest\/kodare %F$/m);
  });
});

describe("dependency watch and the pinned Rust toolchain (T-INV-10, SEC-01, STAB-10)", () => {
  const workflows = readdirSync(join(root, ".github/workflows"))
    .filter((f) => f.endsWith(".yml"))
    .sort()
    .map((f) => ({ name: f, text: read(`.github/workflows/${f}`) }));
  const readChannel = `sed -n 's/^channel = "\\(.*\\)"$/\\1/p' rust-toolchain.toml`;

  it("rust-toolchain.toml pins one exact stable version", () => {
    expect(read("rust-toolchain.toml")).toMatch(/^\[toolchain\]\nchannel = "\d+\.\d+\.\d+"$/m);
  });

  it("every workflow and the Snap install that version, read from rust-toolchain.toml", () => {
    const steps = workflows.flatMap((w) =>
      [...w.text.matchAll(/uses: dtolnay\/rust-toolchain@.*\n\s+with:\n\s+toolchain: (.*)/g)].map(
        (m) => `${w.name}: ${m[1]}`,
      ),
    );
    expect(steps).toEqual([
      // The backend, e2e and coverage jobs (T-INV-70).
      "ci.yml: ${{ steps.rust.outputs.channel }}",
      "ci.yml: ${{ steps.rust.outputs.channel }}",
      "ci.yml: ${{ steps.rust.outputs.channel }}",
      // The macOS build (TASK-000023) and its universal build (TASK-000122).
      "macos.yml: ${{ steps.rust.outputs.channel }}",
      "macos.yml: ${{ steps.rust.outputs.channel }}",
      // The build job and the sbom job (T-INV-26).
      "release.yml: ${{ steps.rust.outputs.channel }}",
      "release.yml: ${{ steps.rust.outputs.channel }}",
      // The Windows test, build and release jobs (TASK-000132).
      "windows.yml: ${{ steps.rust.outputs.channel }}",
      "windows.yml: ${{ steps.rust.outputs.channel }}",
      "windows.yml: ${{ steps.rust.outputs.channel }}",
    ]);
    for (const w of workflows) {
      expect(w.text, w.name).not.toMatch(/toolchain: stable|rustup default stable/);
      if (w.text.includes("steps.rust.outputs.channel"))
        expect(w.text, w.name).toContain(readChannel);
    }
    const snap = read("snap/snapcraft.yaml");
    expect(snap).toContain(readChannel);
    expect(snap).not.toMatch(/rustup (toolchain install|default) stable/);
  });

  it("Dependabot covers the actions, npm, cargo and the toolchain", () => {
    const config = parse(read(".github/dependabot.yml")) as {
      updates: { "package-ecosystem": string; directory: string }[];
    };
    expect(config.updates.map((u) => `${u["package-ecosystem"]} ${u.directory}`).sort()).toEqual([
      "cargo /src-tauri",
      "github-actions /",
      "npm /",
      "rust-toolchain /",
    ]);
  });

  it("the audit workflow checks npm and cargo on pushes, pull requests and a schedule", () => {
    const audit = read(".github/workflows/audit.yml");
    const on = (parse(audit) as { on: Record<string, unknown> }).on;
    expect(Object.keys(on)).toEqual(expect.arrayContaining(["push", "pull_request", "schedule"]));
    expect(audit).toMatch(/run: npm audit --omit=dev --audit-level=(low|moderate|high)\n/);
    expect(audit).toMatch(/run: cargo-audit audit\n/);
  });

  it("every workflow job runs only in the public repository (macOS builds also in the owner's private one)", () => {
    // macos.yml's build, universal and rehearse, the packages rehearsal and windows.yml (the Windows study; all run by
    // hand) also run in the owner's private repository, to find problems before a release; the guard names no
    // repository (the export allows no private name). Nothing else does.
    const ownerOnly = new Set([
      "macos.yml: build",
      "macos.yml: universal",
      "macos.yml: rehearse",
      "packages-rehearsal.yml: flatpak-sources",
      "packages-rehearsal.yml: flatpak",
      "packages-rehearsal.yml: flatpak-run",
      "packages-rehearsal.yml: snap",
      "windows.yml: test",
      "windows.yml: frontend",
      "windows.yml: build",
    ]);
    for (const w of workflows) {
      const jobs = (parse(w.text) as { jobs: Record<string, { if?: string }> }).jobs;
      for (const [id, job] of Object.entries(jobs)) {
        const name = `${w.name}: ${id}`;
        if (ownerOnly.has(name))
          expect(job.if ?? "", name).toMatch(/^github\.repository_owner == 'skoglind'( &&|$)/);
        else expect(job.if ?? "", name).toContain("github.repository == 'skoglind/kodare'");
      }
    }
  });

  it("every action is pinned to a full commit SHA with its release in a comment (PR-B-10)", () => {
    for (const w of workflows)
      for (const m of w.text.matchAll(/uses: (.*)/g))
        expect(m[1], w.name).toMatch(/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # \S/);
  });
});

describe("the Linux build base (T-INV-22, PLAT-02, DEC-000016)", () => {
  type Step = { uses?: string; run?: string; env?: Record<string, unknown> };
  type Job = {
    "runs-on": string;
    if?: string;
    container?: { image: string };
    strategy?: { matrix: { include?: { runner: string; arch: string }[]; runner?: string[] } };
    steps: Step[];
  };
  const jobs = (file: string) =>
    (parse(read(`.github/workflows/${file}`)) as { jobs: Record<string, Job> }).jobs;
  const files = readdirSync(join(root, ".github/workflows")).filter((f) => f.endsWith(".yml"));
  const job = (file: string, id: string) => {
    const j = jobs(file)[id];
    if (!j) throw new Error(`${file} has no job ${id}`);
    return j;
  };
  const build = job("release.yml", "build");
  const backend = job("ci.yml", "backend");

  it("no job runs on the ubuntu-22.04 runners any more (removed 2027-04-17)", () => {
    for (const file of files)
      for (const [id, job] of Object.entries(jobs(file))) {
        const m = job.strategy?.matrix;
        const runners = job["runs-on"].includes("matrix.runner")
          ? [...(m?.include?.map((i) => i.runner) ?? []), ...(m?.runner ?? [])]
          : [job["runs-on"]];
        expect(runners.length, `${file}: ${id}`).toBeGreaterThan(0);
        // macos.yml's macOS jobs (TASK-000023) run on the macOS 15 images, Apple silicon and Intel; windows.yml's (the
        // Windows study, TASK-000132) on Windows Server 2025, its attach job on Linux.
        const allowed =
          file === "macos.yml"
            ? /^(ubuntu-24\.04|macos-15(-intel)?)$/
            : file === "windows.yml"
              ? /^(windows-2025|ubuntu-24\.04)$/
              : /^ubuntu-24\.04(-arm)?$/;
        for (const r of runners) expect(r, `${file}: ${id}`).toMatch(allowed);
      }
  });

  it("Linux builds run in the pinned ubuntu:22.04 container, for x86_64 and aarch64", () => {
    expect(build.strategy?.matrix.include).toEqual([
      { runner: "ubuntu-24.04", arch: "x86_64" },
      { runner: "ubuntu-24.04-arm", arch: "aarch64" },
    ]);
    // The digest of the multi-architecture index, so both runners pull the same release of the image.
    expect(build.container?.image).toMatch(/^ubuntu:22\.04@sha256:[0-9a-f]{64}$/);
    // CI compiles and tests the Rust code against the same libraries.
    expect(backend.container?.image).toBe(build.container?.image);
  });

  it("container jobs install git before the checkout, use no sudo and trust the workspace", () => {
    for (const { steps } of [build, backend]) {
      const apt = steps.findIndex((s) => /apt-get install -y [^]*\bgit\b/.test(s.run ?? ""));
      const checkout = steps.findIndex((s) => s.uses?.startsWith("actions/checkout@"));
      expect(apt).toBeGreaterThanOrEqual(0);
      expect(apt).toBeLessThan(checkout);
      expect(steps[checkout + 1]?.run).toBe(
        'git config --global --add safe.directory "$GITHUB_WORKSPACE"',
      );
      for (const s of steps) expect(s.run ?? "").not.toMatch(/\bsudo\b/);
    }
  });

  it("CI's Rust tests run as a plain user (root ignores file permissions)", () => {
    const test = backend.steps.find((s) => s.run?.includes("cargo test"));
    expect(test?.run).toMatch(/^useradd --uid 1001 /m);
    expect(test?.run).toMatch(
      /^setpriv --reuid=tester --regid=tester --clear-groups -- cargo test --workspace/m,
    );
  });

  it("a test-* tag builds the packages but publishes nothing", () => {
    const on = (
      parse(read(".github/workflows/release.yml")) as { on: { push: { tags: string[] } } }
    ).on;
    expect(on.push.tags).toEqual(["v*", "test-*"]);
    for (const id of [
      "publish",
      "dnf-repo",
      "apt-repo",
      "snap",
      "flatpak-sources",
      "flatpak",
      "flatpak-repo",
    ])
      expect(job("release.yml", id).if, id).toContain("startsWith(github.ref_name, 'v')");
    // The version check applies to a v* tag only; the on-main check to every tag.
    const check = build.steps.find((s) => s.run?.includes("merge-base --is-ancestor"));
    expect(check?.run).toMatch(/if \[\[ "\$GITHUB_REF_NAME" == v\* \]\]; then\n\s+test "v\$v" =/);
    expect(check?.run).toMatch(/\nfi\ngit fetch[^\n]*\ngit merge-base --is-ancestor/);
  });

  it("the AppImage tools run extracted (a container has no FUSE)", () => {
    const step = build.steps.find((s) => s.run?.includes("build/release.sh"));
    expect(step?.env?.APPIMAGE_EXTRACT_AND_RUN).toBe(1);
    expect(build.steps.map((s) => s.run ?? "").join("\n")).not.toContain("libfuse2");
  });

  it("the build asserts the glibc floors: 2.34 for the binaries, 2.35 for the AppImage", () => {
    const steps = build.steps;
    const built = steps.findIndex((s) => s.run?.includes("build/release.sh"));
    const floor = steps.findIndex((s) => s.run?.includes("build/glibc-floor.sh"));
    expect(floor).toBeGreaterThan(built);
    const [binaries, appimage] = (steps[floor]?.run ?? "").split("build/glibc-floor.sh ").slice(1);
    expect(binaries).toMatch(/^2\.34 /);
    for (const bin of ["kodare", "kodare-statusline", "kodare-decision"])
      expect(binaries).toMatch(new RegExp(`src-tauri/target/release/${bin}(\\s|$)`));
    expect(appimage).toBe('2.35 "release-assets/kodare-$(uname -m).AppImage"\n');
    expect(read("build/glibc-floor.sh")).toContain("objdump -T");
  });
});

describe("test infrastructure in CI (T-INV-70, STAB-05, STAB-07, STAB-24)", () => {
  type Step = { uses?: string; run?: string; if?: string; with?: Record<string, unknown> };
  type Job = {
    "runs-on": string;
    "continue-on-error"?: boolean;
    strategy?: { matrix: { runner?: string[] } };
    steps: Step[];
  };
  const jobs = (parse(read(".github/workflows/ci.yml")) as { jobs: Record<string, Job> }).jobs;
  const runs = (job: Job) => job.steps.map((s) => s.run ?? "").join("\n");

  it("the unit and integration tests run on x86_64 and aarch64", () => {
    for (const id of ["frontend", "backend"]) {
      expect(jobs[id]?.["runs-on"], id).toBe("${{ matrix.runner }}");
      expect(jobs[id]?.strategy?.matrix.runner, id).toEqual(["ubuntu-24.04", "ubuntu-24.04-arm"]);
    }
    expect(runs(jobs.frontend!)).toContain("npx vitest run --maxWorkers=4");
    expect(runs(jobs.backend!)).toContain("cargo test --workspace --no-fail-fast");
  });

  it("the wall-clock budgets run alone, after the parallel gate", () => {
    const steps = jobs.frontend!.steps.map((s) => s.run);
    expect(steps.indexOf("npm run test:perf")).toBeGreaterThan(
      steps.indexOf("npx vitest run --maxWorkers=4"),
    );
    expect(JSON.parse(read("package.json")).scripts["test:perf"]).toBe(
      "vitest run -c vitest.perf.config.ts",
    );
  });

  it("E2E runs the smoke and M1-M4 specs on a virtual display; coverage is an artifact", () => {
    const e2e = runs(jobs.e2e!);
    expect(e2e).toMatch(/^xvfb-run -a /m);
    for (const spec of ["smoke", "m1", "m2", "m3", "m4"])
      expect(e2e).toContain(`--spec e2e/specs/${spec}.e2e.ts`);
    const coverage = jobs.coverage!;
    expect(runs(coverage)).toContain("npx vitest run --maxWorkers=4 --coverage");
    expect(runs(coverage)).toContain("cargo llvm-cov --workspace");
    const upload = coverage.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.with).toMatchObject({ name: "coverage", path: "coverage/" });
  });
});

describe("install tests of the release packages (T-INV-23, PLAT-06, STAB-02)", () => {
  type Step = {
    uses?: string;
    run?: string;
    with?: Record<string, unknown>;
    env?: Record<string, unknown>;
  };
  type Job = {
    if?: string;
    needs?: string | string[];
    "continue-on-error"?: string | boolean;
    strategy?: { matrix: { include?: { runner: string; arch: string }[] } };
    steps: Step[];
  };
  const jobs = (parse(read(".github/workflows/release.yml")) as { jobs: Record<string, Job> }).jobs;
  const test = jobs["install-test"];
  const script = read("build/install-test.sh");
  // The matrix rows: target|kind|image|expect|reason|setup.
  const rows = [
    ...script.matchAll(/^ {2}"([\w.-]+)\|(rpm|deb|appimage|aur)\|([^|]+)\|(pass|fail)\|/gm),
  ].map((m) => ({ target: m[1], kind: m[2], image: m[3] ?? "", expect: m[4] }));

  it("runs after the build, for a v* and a test-* tag, on both architectures", () => {
    expect(test).toBeDefined();
    expect(test?.needs).toBe("build");
    expect(test?.if).toBe("github.repository == 'skoglind/kodare'");
    expect(test?.strategy?.matrix.include).toEqual([
      { runner: "ubuntu-24.04", arch: "x86_64" },
      { runner: "ubuntu-24.04-arm", arch: "aarch64" },
    ]);
    // Only the aarch64 run may fail without holding the release back.
    expect(test?.["continue-on-error"]).toBe("${{ matrix.arch == 'aarch64' }}");
  });

  it("tests the build job's packages of its architecture with the script, through docker", () => {
    const steps = test?.steps ?? [];
    const download = steps.find((s) => s.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with).toEqual({ name: "packages-${{ matrix.arch }}", path: "release-assets" });
    const run = steps.find((s) => s.run?.includes("build/install-test.sh"));
    expect(run?.run).toBe("build/install-test.sh release-assets");
    expect(run?.env?.CONTAINER_ENGINE).toBe("docker");
  });

  it("the release waits for it", () => {
    expect(jobs.publish?.needs).toEqual(["build", "install-test", "sbom"]);
  });

  it("the script covers every package kind and pins each image by digest", () => {
    expect(new Set(rows.map((r) => r.kind))).toEqual(new Set(["rpm", "deb", "appimage", "aur"]));
    for (const r of rows)
      expect(r.image, r.target).toMatch(/^docker\.io\/[\w/.-]+:[\w.-]+@sha256:[0-9a-f]{64}$/);
    // The README's targets pass; the known gaps stay in the matrix as expected failures.
    const pass = rows.filter((r) => r.expect === "pass").map((r) => r.target);
    expect(pass).toEqual(
      expect.arrayContaining([
        "fedora-45-rpm",
        "ubuntu-22.04-deb",
        "ubuntu-24.04-deb",
        "debian-12-deb",
        "ubuntu-22.04-appimage",
        "arch-appimage",
        "arch-aur",
      ]),
    );
    expect(rows.find((r) => r.target === "alma-9-rpm")?.expect).toBe("fail");
    expect(script).toMatch(
      /command -v podman[^\n]*engine=podman[^\n]*command -v docker[^\n]*engine=docker/,
    );
  });

  it("runs the binaries without a display and checks the version", () => {
    expect(script).toContain('"$root/usr/bin/kodare" statusline');
    expect(script).toContain("--appimage-extract-and-run statusline");
    expect(script).toMatch(/\[ "\$out" = "kodare-decision \$version" \]/);
    expect(script).toContain("LD_BIND_NOW=1");
  });

  it("the README offers the dnf repository to no RHEL 9 (no WebKitGTK 4.1 there)", () => {
    const readme = read("README.md");
    expect(readme).not.toMatch(/RHEL 9,|# RHEL 9/);
    // The AppImage needs no libfuse2 (its runtime is static); without FUSE it runs extracted.
    expect(readme).not.toContain("`libfuse2`) to run");
    expect(readme).toContain("--appimage-extract-and-run");
  });

  it("checks the four binaries and the packages' declared dependencies (T-INV-25)", () => {
    expect(script).toContain("local bins=(kodare kodare-statusline kodare-decision kodare-task)");
    expect(script).toContain('deps=$(rpm -qpR "$pkg")');
    expect(script).toContain('deps=$(dpkg-deb -f "$pkg" Depends)');
    for (const need of [
      "'libdbus-1.so.3()(64bit)'",
      "'libc.so.6(GLIBC_2.34)(64bit)'",
      "'libdbus-1-3'",
      "'libc6 (>= 2.34)'",
    ])
      expect(script).toContain(need);
  });
});

describe("package dependencies and the README's platform claims (T-INV-25, PLAT-15)", () => {
  const linux = tauriConf.bundle.linux as Record<string, { depends?: string[] }>;
  const readme = read("README.md");
  // The floors the release build asserts (build/glibc-floor.sh in release.yml): binaries 2.34, AppImage 2.35.
  const floor = "2.34";

  it("the RPM requires the D-Bus library by soname and the glibc floor, not a distribution's package name", () => {
    // openSUSE calls the package libdbus-1-3, Fedora dbus-libs: the soname is what both provide.
    expect(linux.rpm?.depends).toEqual([
      "curl",
      "libdbus-1.so.3()(64bit)",
      `libc.so.6(GLIBC_${floor})(64bit)`,
    ]);
  });

  it("the .deb depends on libc6 (>= the floor); the bundler adds WebKitGTK and GTK", () => {
    expect(linux.deb?.depends).toEqual(["curl", "libdbus-1-3", `libc6 (>= ${floor})`]);
  });

  it("the floor matches what the release build asserts", () => {
    expect(read(".github/workflows/release.yml")).toContain(`build/glibc-floor.sh ${floor} `);
  });

  it("the README states the glibc floors, the FUSE need and no RHEL 9", () => {
    expect(readme).toContain(`glibc ${floor} or newer`);
    expect(readme).toContain("glibc 2.35 or newer");
    expect(readme).toMatch(/`fusermount3`/);
    expect(readme).toContain("does not need `libfuse2`");
    expect(readme).toMatch(/\*\*RHEL 9\*\*[^.]*cannot run Kodare/);
  });
});

describe("the signed apt repository (T-INV-24, PLAT-04, DEC-000013)", () => {
  type Step = {
    uses?: string;
    run?: string;
    name?: string;
    if?: string;
    env?: Record<string, string>;
  };
  type Job = {
    if?: string;
    needs?: string | string[];
    concurrency?: { group: string; "cancel-in-progress": boolean };
    steps: Step[];
  };
  const jobs = (parse(read(".github/workflows/release.yml")) as { jobs: Record<string, Job> }).jobs;
  const apt = jobs["apt-repo"];
  const dnf = jobs["dnf-repo"];
  const steps = apt?.steps ?? [];
  const runs = steps.map((s) => s.run ?? "").join("\n");
  const script = read("build/apt-repo.sh");
  const sources =
    /cat >"\$tmp\/repo\/kodare\.sources" <<'EOF'\n([^]*?)\nEOF\n/.exec(script)?.[1] ?? "";
  const rule =
    "/apt/pool/:tag/:file https://github.com/skoglind/kodare/releases/download/:tag/:file 302";

  it("runs after the release, for a v* tag only, one at a time, beside dnf-repo", () => {
    expect(apt).toBeDefined();
    expect(apt?.needs).toBe("publish");
    expect(apt?.if).toBe(dnf?.if);
    expect(apt?.concurrency).toEqual({ group: "apt-repo", "cancel-in-progress": false });
  });

  it("signs with the dnf repository's key, from the same secrets, and forgets the passphrase", () => {
    const imports = (j: Job | undefined) =>
      j?.steps.find((s) => s.run === "build/signing-key.sh import");
    expect(imports(apt)).toBeDefined();
    expect(imports(apt)?.env).toEqual(imports(dnf)?.env);
    expect(imports(apt)?.run).toBe(imports(dnf)?.run);
    const forget = steps.find((s) => s.run === 'rm -f "$RUNNER_TEMP/rpm-passphrase"');
    expect(forget?.if).toBe("always()");
    expect(script).toContain("RPM_SIGN_KEY:?");
  });

  it("lists the .deb files of the newest five releases", () => {
    expect(runs).toContain(
      "gh release download \"$tag\" --dir debs --pattern 'kodare_*_amd64.deb' --pattern 'kodare_*_arm64.deb'",
    );
    expect(runs).toContain("head -n 5");
    expect(runs).toContain("build/apt-repo.sh --keep 5 debs apt-out");
  });

  it("pushes the metadata to the site and adds the pool redirect to GitHub Releases once", () => {
    const push = steps.find((s) => s.run?.includes("public/apt"))?.run ?? "";
    expect(push).toContain("rm -rf public/apt/dists\ncp -r ../apt-out/. public/apt/");
    expect(push).toContain(`rule='${rule}'`);
    expect(push).toContain('grep -qxF "$rule" public/_redirects || printf');
    expect(push).toContain("git add public/apt public/_redirects");
    expect(push).toContain('commit --quiet -m "apt repository: Kodare ${GITHUB_REF_NAME#v}"');
    // The pool path the redirect answers is the one Packages names.
    expect(script).toContain('echo "Filename: pool/v$v/$f"');
    expect(script).toContain("https://github.com/skoglind/kodare/releases/download/:tag/:file");
  });

  it("writes a signed dists/ layout for amd64 and arm64 and checks the signatures like apt", () => {
    expect(script).toContain("archs=(amd64 arm64)");
    expect(script).toMatch(/--digest-algo SHA512 --clearsign --output "\$dist\/InRelease"/);
    expect(script).toMatch(
      /--digest-algo SHA512 --armor --detach-sign \\\n\s+--output "\$dist\/Release\.gpg"/,
    );
    expect(script).toMatch(/gpgv --quiet --keyring "\$tmp\/kodare\.kbx" "\$dist\/InRelease"/);
    expect(script).toContain('echo "SHA256: $(sha256sum "$src/$f" | cut -d\' \' -f1)"');
  });

  it("the sources file and the README agree", () => {
    expect(sources).toMatch(
      /^Types: deb\nURIs: https:\/\/kodare\.app\/apt\/\nSuites: stable\nComponents: main\nSigned-By: \/etc\/apt\/keyrings\/kodare\.asc$/m,
    );
    // No Architectures line: apt would fetch the other architecture's list and offer kodare:arm64 on amd64.
    expect(sources).not.toContain("Architectures:");
    const readme = read("README.md");
    for (const line of [
      "sudo install -d -m 0755 /etc/apt/keyrings",
      "sudo wget -qO /etc/apt/keyrings/kodare.asc https://kodare.app/apt/kodare.asc",
      "sudo wget -qO /etc/apt/sources.list.d/kodare.sources https://kodare.app/apt/kodare.sources",
    ]) {
      expect(readme).toContain(`\n${line}\n`);
      expect(sources).toContain(`#   ${line}\n`);
    }
    expect(readme).toContain("sudo apt update && sudo apt install kodare");
  });
});

describe("release pipeline hardening (T-INV-26, SEC-05, SEC-06, SEC-08, PLAT-05, DEC-000013)", () => {
  type Step = {
    uses?: string;
    run?: string;
    name?: string;
    if?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  };
  type Job = {
    if?: string;
    needs?: string | string[];
    environment?: string;
    permissions?: Record<string, string>;
    steps: Step[];
  };
  const text = read(".github/workflows/release.yml");
  const workflow = parse(text) as {
    env: Record<string, string>;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const jobs = workflow.jobs;
  const job = (id: string) => {
    const j = jobs[id];
    if (!j) throw new Error(`release.yml has no job ${id}`);
    return j;
  };
  const publish = job("publish");
  const sbom = job("sbom");
  const runs = (j: Job) => j.steps.map((s) => s.run ?? "").join("\n");
  const signing = read("build/signing-key.sh");
  const tools = read("build/appimage-tools.sh");
  const releaseSh = read("build/release.sh");
  const readme = read("README.md");
  const securityMd = read("SECURITY.md");
  const fingerprint = workflow.env.RELEASE_SIGNER_FINGERPRINT ?? "";

  it("the jobs that read release secrets, and only those, run in the environment `release`", () => {
    // The build job's one secret is the read-only token for the reviewed AppImage tools (DEC-000046): test-* tags
    // build AppImages too, so it is read outside the environment, and nothing else is.
    const buildSecrets = JSON.stringify(job("build")).match(/secrets\.\w+/g) ?? [];
    expect([...new Set(buildSecrets)].sort()).toEqual([
      "secrets.BUILD_TOOLS_REPOSITORY",
      "secrets.BUILD_TOOLS_TOKEN",
    ]);
    const withSecrets = Object.entries(jobs)
      .filter(([id, j]) => id !== "build" && JSON.stringify(j).includes("secrets."))
      .map(([id]) => id)
      .sort();
    expect(withSecrets).toEqual(["apt-repo", "aur", "dnf-repo", "flatpak-repo", "publish", "snap"]);
    for (const [id, j] of Object.entries(jobs))
      expect(j.environment, id).toBe(withSecrets.includes(id) ? "release" : undefined);
    // Never for a test-* tag (D-205), and no secret at the workflow level.
    for (const id of withSecrets)
      expect(job(id).if, id).toContain("startsWith(github.ref_name, 'v')");
    expect(JSON.stringify(workflow.env)).not.toContain("secrets.");
  });

  it("every job imports the key with build/signing-key.sh, which accepts only the release key", () => {
    expect(fingerprint).toMatch(/^[0-9A-F]{40}$/);
    // The fingerprint the README and SECURITY.md publish (in groups of four).
    const shown = (doc: string) =>
      [...doc.matchAll(/`((?:[0-9A-F]{4} {1,2}){9}[0-9A-F]{4})`/g)].map((m) =>
        (m[1] ?? "").replace(/ /g, ""),
      );
    expect(shown(readme)).toEqual([fingerprint]);
    expect(shown(securityMd)).toEqual([fingerprint]);
    const imports = Object.entries(jobs).flatMap(([id, j]) =>
      j.steps.filter((s) => s.env?.RPM_GPG_PRIVATE_KEY !== undefined).map((s) => ({ id, s })),
    );
    expect(imports.map((i) => i.id).sort()).toEqual([
      "apt-repo",
      "dnf-repo",
      "flatpak-repo",
      "publish",
    ]);
    for (const { id, s } of imports) {
      expect(s.run, id).toBe("build/signing-key.sh import");
      expect(s.env, id).toEqual({
        RPM_GPG_PRIVATE_KEY: "${{ secrets.RPM_GPG_PRIVATE_KEY }}",
        RPM_GPG_PASSPHRASE: "${{ secrets.RPM_GPG_PASSPHRASE }}",
      });
    }
    expect(text).not.toContain("--import");
    expect(signing).toContain("local expected=${RELEASE_SIGNER_FINGERPRINT:?");
    expect(signing).toContain('[ "$fpr" = "$expected" ]');
    // Exactly one key, and a warning while the primary's secret part is still in CI (DEC-000013: subkey only).
    expect(signing).toContain(`[ "$(printf '%s\\n' "$keys" | grep -c .)" = 1 ]`);
    expect(signing).toContain('$15 == "#"');
    expect(signing).toContain("::warning::RPM_GPG_PRIVATE_KEY holds the release key's primary");
  });

  it("publish signs SHA256SUMS once it is complete, checks the signature, then forgets the passphrase", () => {
    const at = (pred: (s: Step) => boolean) => publish.steps.findIndex(pred);
    const rpms = at((s) => s.run?.includes("build/rpm-repo.sh sign") ?? false);
    const sums = at((s) => s.run?.includes("xargs sha256sum > SHA256SUMS") ?? false);
    const sign = at((s) => s.run === "build/signing-key.sh sign-sums release-assets/SHA256SUMS");
    const forget = at((s) => s.run === 'rm -f "$RUNNER_TEMP/rpm-passphrase"');
    const attest = at((s) => s.uses?.startsWith("actions/attest-build-provenance@") ?? false);
    const upload = at((s) => s.run?.includes("gh release upload") ?? false);
    expect(rpms).toBeGreaterThan(0);
    expect(sums).toBeGreaterThan(rpms);
    expect(sign).toBeGreaterThan(sums);
    expect(forget).toBeGreaterThan(sign);
    expect(publish.steps[forget]?.if).toBe("always()");
    expect(attest).toBeGreaterThan(sign);
    expect(upload).toBeGreaterThan(attest);
    expect(publish.steps[upload]?.run).toContain("release-assets/* --clobber");
    // A detached, armoured signature, checked with gpgv against only the release key's public part; gpgv's exit
    // status alone would pass a revoked subkey.
    expect(signing).toMatch(/--armor --detach-sign \\\n\s+--output "\$sums\.asc" "\$sums"/);
    expect(signing).toContain('gpg --batch --export "$expected" >"$tmp/release-key.gpg"');
    expect(signing).toContain(
      'gpgv --status-fd 1 --keyring "$tmp/release-key.gpg" "$sums.asc" "$sums"',
    );
    expect(signing).toContain("grep -q '^\\[GNUPG:\\] GOODSIG '");
    expect(signing).toContain('[ "$primary" != "$expected" ]');
  });

  it("publish attests every file of SHA256SUMS, with only the permissions that needs", () => {
    const attest = publish.steps.find((s) =>
      s.uses?.startsWith("actions/attest-build-provenance@"),
    );
    expect(attest?.uses).toMatch(/^actions\/attest-build-provenance@[0-9a-f]{40}$/);
    expect(attest?.with).toEqual({ "subject-checksums": "release-assets/SHA256SUMS" });
    expect(publish.permissions).toEqual({
      contents: "write",
      "id-token": "write",
      attestations: "write",
    });
    expect(workflow.permissions).toEqual({ contents: "read" });
    for (const [id, j] of Object.entries(jobs))
      if (id !== "publish")
        expect(JSON.stringify(j.permissions ?? {}), id).not.toMatch(/id-token|attestations/);
  });

  it("the sbom job writes CycloneDX SBOMs with pinned tools, never package.json dependencies", () => {
    // For a test-* tag too (an artifact only), without secrets.
    expect(sbom.if).toBe("github.repository == 'skoglind/kodare'");
    const r = runs(sbom);
    expect(r).toMatch(/^cargo install cargo-cyclonedx --version \d+\.\d+\.\d+ --locked$/m);
    expect(r).toMatch(
      /npx -y @cyclonedx\/cyclonedx-npm@\d+\.\d+\.\d+ --package-lock-only --omit dev --spec-version 1\.5 /,
    );
    expect(r).toContain("--format json --spec-version 1.5");
    for (const f of ["sbom-cargo", "sbom-cargo-kodare-decision", "sbom-npm"])
      expect(r).toContain(`"sbom/kodare-$v-${f}.cdx.json"`);
    expect(r).toContain(
      "diff <(purls x86_64-unknown-linux-gnu) <(purls aarch64-unknown-linux-gnu)",
    );
    const upload = sbom.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.with).toEqual({ name: "sbom", path: "sbom/", "if-no-files-found": "error" });
    const pkg = JSON.parse(read("package.json")) as Record<string, Record<string, string>>;
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).join(" ")).not.toContain(
      "cyclonedx",
    );
    // publish attaches them: SHA256SUMS lists them, so they are signed and attested too.
    expect(publish.needs).toContain("sbom");
    const download = publish.steps.find(
      (s) => s.uses?.startsWith("actions/download-artifact@") && s.with?.name === "sbom",
    );
    expect(download?.with).toEqual({ name: "sbom", path: "release-assets" });
  });

  it("the build job downloads nothing unpinned: exact Node.js, no cache, no install scripts", () => {
    expect(workflow.env.NODE_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    for (const id of ["build", "sbom"]) {
      const node = job(id).steps.find((s) => s.uses?.startsWith("actions/setup-node@"));
      expect(node?.with, id).toEqual({ "node-version": "${{ env.NODE_VERSION }}" });
    }
    expect(runs(job("build"))).toMatch(/^npm ci --ignore-scripts$/m);
    expect(text).not.toMatch(/cache: npm|rust-cache|actions\/cache@/);
    expect(releaseSh).toContain("LDAI_RUNTIME_FILE=$(build/appimage-tools.sh fetch)");
    expect(releaseSh).toContain('build/appimage-tools.sh check "$out/kodare-$arch.AppImage"');
  });

  it("every AppImage tool is pinned by an https URL (or our build-tools release) and SHA-256, for both architectures", () => {
    const table = (/^pins='\n([^']*)'$/m.exec(tools)?.[1] ?? "").trim().split("\n");
    const pins = table.map((line) => {
      const [file = "", arch = "", url = "", want = "", kept = ""] = line.split("|");
      return { file, arch, url, want, kept };
    });
    expect(pins.length).toBe(8);
    for (const p of pins) {
      // `mirror:<asset id>`: the reviewed copy in a private repository's build-tools release (DEC-000045/-046).
      expect(p.url, p.file).toMatch(
        /^(https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/releases\/download\/[\w.-]+\/[\w.-]+|mirror:\d+)$/,
      );
      expect(p.want, p.file).toMatch(/^[0-9a-f]{64}$/);
      expect(p.kept, p.file).toMatch(/^[0-9a-f]{64}$/);
      // Only linuxdeploy is patched by the bundler after the download.
      expect(p.want === p.kept, p.file).toBe(!/^linuxdeploy-[0-9a-f]{7}-/.test(p.file));
    }
    for (const arch of ["x86_64", "aarch64"]) {
      const files = pins.filter((p) => p.arch === arch).map((p) => p.file.replace(arch, "<arch>"));
      expect(files.length, arch).toBe(4);
      expect(files, arch).toEqual(
        expect.arrayContaining([
          "AppRun-<arch>",
          "linuxdeploy-plugin-appimage.AppImage",
          "kodare-appimage-runtime-<arch>",
          expect.stringMatching(/^linuxdeploy-[0-9a-f]{7}-<arch>\.AppImage$/),
        ]),
      );
    }
    expect(tools).toContain("curl --proto '=https' --tlsv1.2 -fsSL");
    expect(tools).toContain("https://api.github.com/repos/$repo/releases/assets/${url#mirror:}");
    expect(tools).toContain('-H "Authorization: Bearer $token"');
    expect(tools).toContain('runtime="kodare-appimage-runtime-$arch"');
  });

  it("the README and SECURITY.md say how to verify a release and what to do when the key changes", () => {
    for (const line of [
      "wget -qO- https://kodare.app/rpm/kodare.gpg | gpg --dearmor > kodare-keyring.gpg",
      "gpgv --keyring ./kodare-keyring.gpg SHA256SUMS.asc SHA256SUMS",
      "sha256sum -c --ignore-missing SHA256SUMS",
      "gh attestation verify kodare-x86_64.rpm --repo skoglind/kodare",
    ])
      expect(readme).toContain(`\n${line}\n`);
    expect(readme).toContain("(SECURITY.md#release-signing)");
    expect(securityMd).toContain("\n## Release signing\n");
    expect(securityMd).toContain(
      "`sudo wget -qO /etc/apt/keyrings/kodare.asc https://kodare.app/apt/kodare.asc`",
    );
    expect(securityMd).toContain("`sudo rpm --import https://kodare.app/rpm/kodare.gpg`");
  });
});

describe("the website pushes rebase with a git identity (TASK-000104)", () => {
  // dnf-repo and apt-repo push to the website repository at the same time; the loser's retry `git pull --rebase`
  // replays its commit and needs a committer identity. `git -c user.name=…` on the commit alone does not reach the
  // rebase (release 26.4.0881: "empty ident name"), so the checkout's config must hold it before the commit.
  type Step = { run?: string; "working-directory"?: string };
  const jobs = (
    parse(read(".github/workflows/release.yml")) as {
      jobs: Record<string, { concurrency?: { group: string }; steps: Step[] }>;
    }
  ).jobs;
  const name = 'git config user.name "github-actions[bot]"';
  const email = 'git config user.email "41898282+github-actions[bot]@users.noreply.github.com"';

  for (const id of ["dnf-repo", "apt-repo", "flatpak-repo"]) {
    it(`${id} sets the identity in the site checkout before its commit and the retry's rebase`, () => {
      const job = jobs[id];
      if (!job) throw new Error(`release.yml has no job ${id}`);
      const pushes = job.steps.filter((s) => s.run?.includes("git pull --rebase"));
      expect(pushes).toHaveLength(1);
      const [push] = pushes;
      expect(push?.["working-directory"]).toBe("site");
      const lines = (push?.run ?? "").split("\n").map((l) => l.trim());
      const at = (pred: (l: string) => boolean) => lines.findIndex(pred);
      const iName = at((l) => l === name);
      const iEmail = at((l) => l === email);
      const iCommit = at((l) => l.startsWith("git commit "));
      const iPull = at((l) => l.startsWith("git pull --rebase "));
      expect(iName, "git config user.name").toBeGreaterThanOrEqual(0);
      expect(iEmail, "git config user.email").toBeGreaterThanOrEqual(0);
      expect(iCommit).toBeGreaterThan(Math.max(iName, iEmail));
      expect(iPull).toBeGreaterThan(iCommit);
      // No per-command identity that would leave the rebase without one.
      expect(push?.run).not.toMatch(/git\s+-c\s+user\./);
    });
  }

  it("keeps a separate concurrency group per job (a shared one could drop a release's push)", () => {
    expect(jobs["dnf-repo"]?.concurrency?.group).toBe("dnf-repo");
    expect(jobs["apt-repo"]?.concurrency?.group).toBe("apt-repo");
    expect(jobs["flatpak-repo"]?.concurrency?.group).toBe("flatpak-repo");
  });
});

describe("macOS (TASK-000023, TASK-000024, PLAT-13, PLAT-14)", () => {
  type Step = {
    uses?: string;
    run?: string;
    if?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  };
  type Job = {
    "runs-on": string;
    if?: string;
    needs?: string;
    environment?: string;
    permissions?: Record<string, string>;
    strategy?: { matrix: { include?: Record<string, string>[]; arch?: string[] } };
    steps: Step[];
  };
  const text = read(".github/workflows/macos.yml");
  const workflow = parse(text) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const job = (id: string) => {
    const j = workflow.jobs[id];
    if (!j) throw new Error(`macos.yml has no job ${id}`);
    return j;
  };
  const runs = (j: Job) => j.steps.map((s) => s.run ?? "").join("\n");
  const macConf = JSON.parse(read("src-tauri/tauri.macos.conf.json"));

  it("runs only when the owner starts it (macOS minutes are expensive)", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("builds and tests on Apple silicon and Intel: vitest, clippy, cargo test, an unsigned app and .dmg", () => {
    const build = job("build");
    expect(build.strategy?.matrix.include?.map((i) => [i.runner, i.target])).toEqual([
      ["macos-15", "aarch64-apple-darwin"],
      ["macos-15-intel", "x86_64-apple-darwin"],
    ]);
    const r = runs(build);
    expect(r).toContain("npx vitest run");
    expect(r).toContain("cargo clippy --workspace --all-targets -- -D warnings");
    expect(r).toContain("cargo test --workspace");
    expect(r).toContain("build/release-macos.sh --target ${{ matrix.target }}");
    // No secret ever reaches the job that runs npm and cargo code.
    expect(JSON.stringify(build)).not.toContain("secrets.");
    expect(build.environment).toBeUndefined();
    const upload = build.steps.find((s) => s.uses?.startsWith("actions/upload-artifact@"));
    expect(upload?.with?.name).toBe("macos-${{ matrix.arch }}");
  });

  it("signs, notarizes and attaches only for a release tag, in the environment release, without npm or cargo", () => {
    for (const id of ["sign", "attach"]) {
      expect(job(id).if, id).toContain("startsWith(github.ref, 'refs/tags/v')");
      expect(job(id).environment, id).toBe("release");
      expect(runs(job(id)), id).not.toMatch(/\b(npm|npx|cargo)\b/);
    }
    const sign = job("sign");
    expect(sign.needs).toBe("build");
    expect(runs(sign)).toContain('build/macos-sign.sh "$zip" signed');
    expect(runs(sign)).toContain("build/macos-keychain.sh import");
    // Every step after the check runs only when the secrets are there; the keychain is removed in any case.
    const check = sign.steps.findIndex((s) => s.run?.includes('echo "present=1"'));
    expect(check).toBeGreaterThanOrEqual(0);
    for (const s of sign.steps.slice(check + 1, -1))
      expect(s.if, JSON.stringify(s)).toBe("steps.secrets.outputs.present == '1'");
    expect(sign.steps.at(-1)).toMatchObject({
      if: "always()",
      run: "build/macos-keychain.sh delete",
    });
    // Only the attach job may write, and only the release's contents.
    expect(job("attach").permissions).toEqual({ contents: "write" });
    expect(job("build").permissions).toBeUndefined();
    expect(sign.permissions).toBeUndefined();
    expect(runs(job("attach"))).toContain('gh release upload "$GITHUB_REF_NAME"');
    expect(runs(job("attach"))).toContain("build/homebrew-cask.sh");
  });

  it("names Tauri's Apple secrets and the release key's only where they are used", () => {
    const named = [...text.matchAll(/\$\{\{ secrets\.(\w+)/g)].map((m) => m[1]).sort();
    expect([...new Set(named)]).toEqual([
      "APPLE_API_ISSUER",
      "APPLE_API_KEY",
      "APPLE_API_PRIVATE_KEY",
      "APPLE_CERTIFICATE",
      "APPLE_CERTIFICATE_PASSWORD",
      "APPLE_ID",
      "APPLE_PASSWORD",
      "APPLE_TEAM_ID",
      "RPM_GPG_PASSPHRASE",
      "RPM_GPG_PRIVATE_KEY",
    ]);
    // The release key only in attach (environment release, no npm or cargo).
    for (const [id, j] of Object.entries(workflow.jobs))
      expect(JSON.stringify(j).includes("RPM_GPG"), id).toBe(id === "attach");
  });

  it("attach signs SHA256SUMS-macos with the release key, as publish signs SHA256SUMS (TASK-000122)", () => {
    const release = parse(read(".github/workflows/release.yml")) as { env: Record<string, string> };
    expect(
      (workflow as unknown as { env: Record<string, string> }).env.RELEASE_SIGNER_FINGERPRINT,
    ).toBe(release.env.RELEASE_SIGNER_FINGERPRINT);
    const attach = job("attach");
    const at = (pred: (s: Step) => boolean) => attach.steps.findIndex(pred);
    const sums = at((s) => s.run?.includes("xargs sha256sum > SHA256SUMS-macos") ?? false);
    const imported = at((s) => s.run === "build/signing-key.sh import");
    const sign = at((s) => s.run === "build/signing-key.sh sign-sums attach/SHA256SUMS-macos");
    const forget = at((s) => s.run === 'rm -f "$RUNNER_TEMP/rpm-passphrase"');
    const upload = at((s) => s.run?.includes("gh release upload") ?? false);
    expect(sums).toBeGreaterThanOrEqual(0);
    expect(imported).toBeGreaterThan(sums);
    expect(attach.steps[imported]?.env).toEqual({
      RPM_GPG_PRIVATE_KEY: "${{ secrets.RPM_GPG_PRIVATE_KEY }}",
      RPM_GPG_PASSPHRASE: "${{ secrets.RPM_GPG_PASSPHRASE }}",
    });
    expect(sign).toBeGreaterThan(imported);
    expect(forget).toBeGreaterThan(sign);
    expect(attach.steps[forget]?.if).toBe("always()");
    expect(upload).toBeGreaterThan(sign);
    expect(attach.steps[upload]?.run).toContain("attach/* --clobber");
  });

  it("attach takes the unsigned builds while there is no signed one, both architectures, no cask (TASK-000137)", () => {
    const attach = job("attach");
    const download = attach.steps.find((s) => s.uses?.startsWith("actions/download-artifact@"));
    expect(download?.with?.pattern).toBe("macos-*");
    const r = runs(attach);
    expect(r).toContain('dir="signed/macos-$arch-signed"');
    expect(r).toContain('dir="signed/macos-$arch"');
    expect(r).toContain(
      'for arch in arm64 x86_64; do test -f "attach/kodare-macos-$arch.dmg" && test -f "attach/kodare-macos-$arch.zip"; done',
    );
    // The cask is written only from signed builds.
    expect(r).toContain("signed/macos-arm64-signed/SHA256SUMS \\");
    expect(r).toContain("The cask needs both signed builds.");
  });

  it("rehearses the release without Apple and without secrets: self-signed hardened runtime, the cask, a start", () => {
    const rehearse = job("rehearse");
    expect(rehearse.needs).toBe("build");
    expect(rehearse.if).toContain("inputs.rehearse");
    expect(JSON.stringify(rehearse)).not.toContain("secrets.");
    expect(rehearse.environment).toBeUndefined();
    // Read-only, plus the actions scope to download an earlier run's builds (artifacts_from).
    expect(rehearse.permissions).toEqual({ contents: "read", actions: "read" });
    expect(job("build").if).toContain("inputs.artifacts_from == ''");
    const downloads = rehearse.steps.filter((s) =>
      s.uses?.startsWith("actions/download-artifact@"),
    );
    expect(downloads.length).toBe(2);
    for (const d of downloads)
      expect(d.with?.["run-id"]).toBe("${{ inputs.artifacts_from || github.run_id }}");
    const r = runs(rehearse);
    expect(r).toContain("build/macos-keychain.sh import");
    expect(r).toContain('build/macos-sign.sh --rehearse "$zip" signed');
    expect(r).toContain("flags=0x10000(runtime)");
    expect(r).toContain('build/macos-smoke.sh "$app" rehearse/smoke-signed');
    expect(r).toContain("build/homebrew-cask.sh");
    expect(r).toContain("brew audit --cask --strict");
    expect(r).toContain("brew uninstall --cask --zap");
    // The throw-away identity and its keychain go in any case.
    const cleanup = rehearse.steps.find((s) => s.run?.includes("build/macos-keychain.sh delete"));
    expect(cleanup?.if).toBe("always()");
    // Only --rehearse skips Apple's steps; the release's sign job never passes it.
    expect(runs(job("sign"))).not.toContain("--rehearse");
    const script = read("build/macos-sign.sh");
    expect(script).toMatch(/if \[ "\$rehearse" = 0 \]; then\n  xcrun stapler staple "\$app"/);
    expect(script).toMatch(/if \[ "\$rehearse" = 0 \]; then\n  xcrun stapler staple "\$dmg"/);
  });

  it("builds a universal app only when asked, never into a release (TASK-000122)", () => {
    const universal = job("universal");
    expect(universal.if).toContain("inputs.universal");
    expect(runs(universal)).toContain("build/release-macos.sh --target universal-apple-darwin");
    expect(JSON.stringify(universal)).not.toContain("secrets.");
    expect(universal.environment).toBeUndefined();
    expect(job("sign").needs).toBe("build");
    const script = read("build/release-macos.sh");
    // A universal binary's otool output has a header line per architecture: only the library lines are checked.
    expect(script).toContain("otool -L \"$1\" | awk '/^[[:space:]]/ {print $1}'");
  });

  it("bundles an app and a .dmg for macOS 13+, hardened, with its own icon, entitlements and Info.plist", () => {
    expect(macConf.bundle.targets).toEqual(["app", "dmg"]);
    expect(macConf.bundle.macOS.minimumSystemVersion).toBe("13.0");
    expect(macConf.bundle.macOS.hardenedRuntime).toBe(true);
    expect(macConf.bundle.icon).toContain("icons/icon.icns");
    expect(readFileSync(join(root, "src-tauri/icons/icon.icns")).subarray(0, 4).toString()).toBe(
      "icns",
    );
    const entitlements = read(`src-tauri/${macConf.bundle.macOS.entitlements}`);
    // Not sandboxed and no hardened-runtime exception (see the file).
    expect(entitlements).toMatch(/<dict\/>/);
    expect(entitlements).not.toContain("<key>");
    expect(read(`src-tauri/${macConf.bundle.macOS.infoPlist}`)).toContain(
      "NSDocumentsFolderUsageDescription",
    );
    // The Linux packages stay as they are.
    expect(tauriConf.bundle.targets).toEqual(["rpm", "deb", "appimage"]);
  });

  it("the build script checks the four binaries in the app and the helpers' libraries", () => {
    const script = read("build/release-macos.sh");
    expect(script).toContain("for b in kodare kodare-statusline $helpers; do");
    expect(script).toContain('helpers="kodare-decision kodare-task"');
    expect(script).toContain(
      '"externalBin\\":[\\"binaries/kodare-decision\\",\\"binaries/kodare-task\\"]',
    );
    expect(script).toContain("otool -L");
    expect(script).toContain("shasum -a 256");
    const sign = read("build/macos-sign.sh");
    expect(sign).toContain("--options runtime --timestamp --entitlements");
    expect(sign).toMatch(/xcrun stapler staple "\$app"/);
    expect(sign).toMatch(/xcrun stapler staple "\$dmg"/);
  });

  it("the Homebrew cask template is filled per release and installs the CLIs", () => {
    const cask = read("build/homebrew/kodare.rb.in");
    for (const placeholder of ["@VERSION@", "@SHA256_ARM64@", "@SHA256_X86_64@"])
      expect(cask).toContain(placeholder);
    expect(cask).toContain(
      'url "https://github.com/skoglind/kodare/releases/download/v#{version}/kodare-#{version}-macos-#{arch}.dmg"',
    );
    for (const bin of ["kodare", "kodare-decision", "kodare-task"])
      expect(cask).toContain(`binary "#{appdir}/Kodare.app/Contents/MacOS/${bin}"`);
  });
});

describe("Windows (TASK-000132)", () => {
  type Step = {
    uses?: string;
    run?: string;
    if?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  };
  type Job = {
    "runs-on": string;
    if?: string;
    needs?: string;
    environment?: string;
    permissions?: Record<string, string>;
    steps: Step[];
  };
  const workflow = parse(read(".github/workflows/windows.yml")) as {
    on: Record<string, unknown>;
    permissions: Record<string, string>;
    env: Record<string, string>;
    jobs: Record<string, Job>;
  };
  const job = (id: string) => {
    const j = workflow.jobs[id];
    if (!j) throw new Error(`windows.yml has no job ${id}`);
    return j;
  };
  const runs = (j: Job) => j.steps.map((s) => s.run ?? "").join("\n");

  it("runs only when the owner starts it; read-only by default", () => {
    expect(Object.keys(workflow.on)).toEqual(["workflow_dispatch"]);
    expect(workflow.permissions).toEqual({ contents: "read" });
  });

  it("the jobs that build from any ref hold no secret and sign with a throw-away certificate only", () => {
    for (const id of ["test", "frontend", "build"]) {
      expect(JSON.stringify(job(id)), id).not.toMatch(/secrets\.|vars\.|id-token/);
      expect(job(id).environment, id).toBeUndefined();
    }
    const r = runs(job("build"));
    expect(r).toContain("./build/windows-sign.ps1 -Rehearse");
    expect(r).toContain("KODARE_SIGN=rehearse build/release-windows.sh --sign");
    expect(r).toContain("winget validate --manifest winget");
  });

  it("release and attach run for a release tag in the public repository, in the environment release", () => {
    for (const id of ["release", "attach"]) {
      expect(job(id).if, id).toBe(
        "github.repository == 'skoglind/kodare' && startsWith(github.ref, 'refs/tags/v')",
      );
      expect(job(id).environment, id).toBe("release");
    }
    expect(job("attach").needs).toBe("release");
    // The OIDC token (Artifact Signing) only where the build is signed; the release key only in attach.
    expect(job("release").permissions).toEqual({ contents: "read", "id-token": "write" });
    expect(job("attach").permissions).toEqual({ contents: "write" });
    for (const [id, j] of Object.entries(workflow.jobs))
      expect(JSON.stringify(j).includes("RPM_GPG"), id).toBe(id === "attach");
    // The eSigner credentials (DEC-000058) reach one step only, which loads the certificate; it is unloaded always.
    // The other secrets are identifiers (secrets because variables are unmasked in the public logs): the Azure IDs for
    // azure/login and the signing route's names for the build.
    const withSecrets = job("release").steps.filter((s) => JSON.stringify(s).includes("secrets."));
    const names = (s: Step) => [...new Set(JSON.stringify(s).match(/secrets\.\w+/g) ?? [])].sort();
    const esigner = withSecrets.filter((s) => JSON.stringify(s).includes("secrets.ES_"));
    expect(esigner.map((s) => s.run)).toEqual(["./build/windows-esigner.ps1 load"]);
    expect(names(esigner[0]!)).toEqual([
      "secrets.ES_PASSWORD",
      "secrets.ES_TOTP_SECRET",
      "secrets.ES_USERNAME",
    ]);
    expect(
      withSecrets
        .flatMap(names)
        .filter((n) => !n.startsWith("secrets.ES_"))
        .sort(),
    ).toEqual([
      "secrets.AZURE_CLIENT_ID",
      "secrets.AZURE_SUBSCRIPTION_ID",
      "secrets.AZURE_TENANT_ID",
      "secrets.WINDOWS_SIGN_ACCOUNT",
      "secrets.WINDOWS_SIGN_ENDPOINT",
      "secrets.WINDOWS_SIGN_PROFILE",
      "secrets.WINDOWS_SIGN_THUMBPRINT",
    ]);
    // No variable but the switch: variables are printed unmasked in the public logs.
    expect([...new Set(JSON.stringify(workflow).match(/vars\.\w+/g) ?? [])]).toEqual([
      "vars.WINDOWS_SIGN",
    ]);
    const unload = job("release").steps.find((s) => s.run === "./build/windows-esigner.ps1 unload");
    expect(unload?.if).toMatch(/^always\(\) && /);
    const r = runs(job("release"));
    // Unsigned while WINDOWS_SIGN is unset (DEC-000058: the first Windows releases), signed once a route is set.
    expect(r).toContain(
      'if [ -z "$ROUTE" ]; then\n  build/release-windows.sh --out release-assets',
    );
    expect(r).toContain("build/release-windows.sh --sign --out release-assets");
    expect(r).toContain("$smoke.Signed = $true");
    expect(r).toMatch(/""\)\n\s+# DEC-000058[^\n]*\n\s+echo "::notice::[^"]*released unsigned/);
    // No build cache in the job that signs.
    expect(JSON.stringify(job("release"))).not.toContain("rust-cache");
  });

  it("attach signs SHA256SUMS-windows with the release key and writes the winget manifests", () => {
    const release = parse(read(".github/workflows/release.yml")) as { env: Record<string, string> };
    expect(workflow.env.RELEASE_SIGNER_FINGERPRINT).toBe(release.env.RELEASE_SIGNER_FINGERPRINT);
    const r = runs(job("attach"));
    const order = [
      "xargs sha256sum > SHA256SUMS-windows",
      "build/signing-key.sh import",
      "build/signing-key.sh sign-sums attach/SHA256SUMS-windows",
      "gh release upload",
      "build/winget-manifest.sh",
    ].map((s) => r.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // The stable names too: the README and the website link releases/latest/download/kodare-windows-x64-setup.exe.
    expect(r).toContain(
      "cp signed/kodare-*windows-x64-setup.exe signed/kodare-*windows-x64.zip attach/",
    );
    expect(r).toContain(
      "test -f attach/kodare-windows-x64-setup.exe && test -f attach/kodare-windows-x64.zip",
    );
  });

  it("build/release-windows.sh signs through build/windows-sign.ps1 and checks every signature", () => {
    const sh = read("build/release-windows.sh");
    expect(sh).toContain('\\"signCommand\\"');
    expect(sh).toContain("build/windows-sign.ps1");
    expect(sh).toMatch(/signed "\$f" \|\|/);
    const ps = read("build/windows-sign.ps1");
    // The Artifact Signing client is pinned by version and hash; every signature is timestamped and verified.
    expect(ps).toMatch(/\$version = "\d+\.\d+\.\d+"/);
    expect(ps).toMatch(/\$sha256 = "[0-9A-F]{64}"/);
    expect(ps).toContain('"/tr", $timestamp');
    expect(ps).toContain("verify /pa");
    // The self-signed root is trusted only on a CI runner.
    expect(ps).toContain("if (-not $env:GITHUB_ACTIONS)");
    // eSigner CKA is pinned by version and hash, like the Artifact Signing client.
    const cka = read("build/windows-esigner.ps1");
    expect(cka).toMatch(/\$version = "\d+\.\d+\.\d+"/);
    expect(cka).toMatch(/\$sha256 = "[0-9A-F]{64}"/);
    expect(cka).toContain("Get-FileHash -Algorithm SHA256");
  });
});
