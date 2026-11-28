// @vitest-environment node
// Tauri configuration tests.
// AC-M0-01 (window config), AC-M0-06 (CSP, REQ-SEC-07), AC-M1-24 groundwork (REQ-SEC-03: explicit, minimal permissions).
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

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
      expect(src).not.toMatch(/initialization_script|for_main_frame_only|all_frames/);
    }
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
    "allow-settings-load",
    "allow-settings-set-font-size",
    "allow-settings-write-global",
    "allow-settings-write-project", // D-103: display keys of the project's .kodare/settings.json only
    "allow-settings-share-project", // T-P10-06 (Q2, D-147): moves shareable keys from settings.json to config.json
    "allow-project-gitignore-share", // T-P10-06 (Q2, D-147): adds the config.json exception after a preview
    "allow-git-status",
    "allow-git-diff",
    "allow-git-blame", // D-097: inline blame, guarded as git_diff
    // T-CHG-13 (D-098): GitHub through the user's gh; reply / resolve post on GitHub, on a click only.
    "allow-github-inbox",
    "allow-github-pr",
    "allow-github-reply",
    "allow-github-resolve",
    "allow-activity-read",
    "allow-changelog-read",
    "allow-statusline-status",
    "allow-usage-read",
    "allow-statusline-install",
    "allow-statusline-uninstall",
    "allow-claude-info",
    "allow-claude-test",
    "allow-agents-list",
    "allow-jira-token-set",
    "allow-jira-token-delete",
    "allow-jira-token-status",
    "allow-jira-site-confirm", // T-SAFE-06 (J4): confirms the site a project's file names; the host is compared only
    "allow-project-trust-status", // T-TRUST-01 (D-135): whether the user trusts the project (UUID + canonical root)
    "allow-project-trust-set", // T-TRUST-01 (D-135): trust / revoke in Kodare's own project-trust.json, on the user's click
    "allow-jira-search",
    "allow-jira-test",
    "allow-jira-issue",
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
    "allow-aiws-status", // T-M5-01: the effective AI workspace and its state (nothing created)
    "allow-aiws-confirm", // T-M5-01 (D-112): records a confirmed outside path in Kodare's own aiws-trust.json
    "allow-aiws-take-ownership", // T-M5-03: rewrites only <aiws>/.kodare/owner.json, on the user's explicit action
    "allow-aiws-create", // T-M5-04: creates the missing AI workspace (+ parents) and its owner marker, on the user's action
    "allow-aiws-dismiss-previous", // T-M5-04 (D-119): forgets the previous location in Kodare's aiws-locations.json
    "allow-aiws-init-structure", // T-M5-05: creates the missing standard folders and templates (create-only) in an `ok` AI workspace, on the user's action
    "allow-decisions-listen", // T-M6-06: derived decisions summaries over a Channel (no event permission)
    "allow-decisions-list", // T-M6-06: a project's decisions summary (id only; read-only, derived in the backend)
    "allow-decision-show", // T-M6-06: one decision in full (id + a checked DEC-NNNNNN; read-only)
    "allow-fs-backups",
    "allow-page-token",
    "allow-page-open-external",
    "allow-fs-backup-read",
    "allow-drafts-write", // T-P10-03 (J12): opt-in drafts of unsaved documents, in Kodare's private state folder
    "allow-drafts-list",
    "allow-drafts-delete",
    "allow-drafts-clear",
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
    // T-M7-06: opens (or focuses) the Decision Inbox window; the project only selects what it shows.
    "allow-inbox-open",
    // T-M7-06: the open projects' ids, tab names and roots and the active tab, for the Inbox window to follow (no
    // path is used for anything but matching a `--decisions <dir>` request).
    "allow-inbox-sync",
    // T-M7-07: the Inbox window's unsent answers (decision ids and titles, for the close question) and the project
    // files its decisions link to, which this window opens in Documents through its own path guard.
    "allow-inbox-main-listen",
  ];
  const EXPECTED_PERMISSIONS = [...CORE_PERMISSIONS, ...APP_PERMISSIONS];
  // The Decision Inbox window's own capability (T-M7-06, ADR-0001 least privilege): only reading and answering
  // decisions, auto mode's countdown and pause, the error log, and its own window commands. No core window, dialog,
  // file, terminal, settings, network or close-flow permission.
  const INBOX_PERMISSIONS = [
    "allow-decisions-listen", // its own channel, per webview (T-M7-06 fixed the single shared channel)
    "allow-decisions-list",
    "allow-decision-show",
    "allow-decision-answer", // the confirmed answer, through the same write gate as the main window
    "allow-decision-commit-proposal", // auto mode's commit after the countdown (the backend writes one answer)
    "allow-decision-auto-status", // the level, read only (it is set in the main window's Settings)
    "allow-decision-proposal-pause", // the user stepped in: kept in Kodare's config, shared with the main window
    "allow-decision-proposals-paused",
    "allow-diagnostics-log", // an unhandled error of this page into Kodare's local log (redacted)
    "allow-inbox-listen", // the open projects, open requests and its options over a Channel
    "allow-inbox-showing", // the project it shows: the backend sets the title from its own list
    "allow-inbox-options-set", // "Always on top" and "Open at start", applied and saved by the backend
    "allow-inbox-close", // Ctrl+W closes this window only
    // T-M7-07: which decisions hold an unsent answer (ids and titles only), so closing this window or Kodare asks
    // first; nothing is written.
    "allow-inbox-drafts",
    // T-M7-07: a file link in a decision, handed to the main window's Documents. The backend accepts only an open
    // project and a relative path inside it; the main window reads it through its path guard. This window itself
    // still reads no file.
    "allow-inbox-open-file",
  ];

  it("each registered command is granted, and each granted app permission names a registered command", () => {
    // Cross-check only: the expected set itself is the literal list above.
    expect(APP_PERMISSIONS).toHaveLength(111);
    // Every command is granted to one of the two windows; the Inbox window's own commands to it only.
    const granted = new Set([...APP_PERMISSIONS, ...INBOX_PERMISSIONS]);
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
    expect(fileCaps.map((c) => c.identifier).sort()).toEqual(["decisions-window", "default"]);
    const main = fileCaps.find((c) => c.identifier === "default")!;
    expect(permissionIds(main).sort()).toEqual([...EXPECTED_PERMISSIONS].sort());
    const inbox = fileCaps.find((c) => c.identifier === "decisions-window")!;
    expect(permissionIds(inbox).sort()).toEqual([...INBOX_PERMISSIONS].sort());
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
      expect(p, p).toMatch(/^allow-(decisions?-|inbox-|diagnostics-log$)/);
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
      inbox_listen: "inbox::InboxHub",
      // T-M7-07: the main window's side of the Inbox hub.
      inbox_main_listen: "inbox::InboxHub>().main_loading",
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
    expect([...start.params.keys()].sort()).toEqual(["id", "onHits", "query", "showExcluded"]);
    expect([...cancel.params.keys()]).toEqual(["searchId"]);
  });

  it("outside fs, only project_open (the folder to register), reveal, terminal_cd, watch_set, page_open_external (guarded), git_diff and git_blame (lexically checked and guarded), aiws_confirm, aiws_take_ownership, aiws_create, aiws_dismiss_previous and aiws_init_structure (compared only) take a path", () => {
    const withPath = rustCommands
      .filter((c) => !c.name.startsWith("fs_"))
      .filter((c) => [...c.params.keys()].some((n) => /path|dir|file/i.test(n)));
    expect(withPath.map((c) => c.name).sort()).toEqual([
      "aiws_confirm",
      "aiws_create",
      "aiws_dismiss_previous",
      "aiws_init_structure",
      "aiws_take_ownership",
      "git_blame",
      "git_diff",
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
    // page_open_external: a project id and a wire path, decoded and guarded (T-M4-12).
    expect([...rustCommands.find((c) => c.name === "page_open_external")!.params]).toEqual([
      ["id", "String"],
      ["path", "String"],
    ]);
    expect(rust("src-tauri/src/page.rs")).toMatch(/let file = resolve_in_root\(&root, &rel\)\?;/);
    // git_diff: plain relative components only, passed to git as a `:(literal)` pathspec (F14-12).
    expect(rust("src-tauri/src/git.rs")).toMatch(/Component::Normal\(_\)/);
    expect(rust("src-tauri/src/git.rs")).toMatch(/:\(literal\)/);
    // git_blame (D-097): the same check and path guard as git_diff.
    expect(rust("src-tauri/src/git.rs")).toMatch(
      /let guarded = guarded_file\(root, rel\)\?;[\s\S]*blame/,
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
    const defaults = read("src/state/settingsStore.ts");
    expect([...defaults.matchAll(/\{ id: "([a-z]+)", visible: true \}/g)].map((m) => m[1])).toEqual(
      tsIds,
    );
  });
});

describe("desktop entries offer the Decision Inbox (T-M7-06)", () => {
  const action = (entry: string, exec: RegExp) => {
    expect(entry).toMatch(/^Actions=decisions;$/m);
    const section = entry.slice(entry.indexOf("[Desktop Action decisions]"));
    expect(section).toMatch(/^Name=Decision Inbox$/m);
    expect(section).toMatch(exec);
  };

  it("the RPM / .deb / AppImage entry is Kodare's own template, with the action", () => {
    const linux = tauriConf.bundle.linux;
    expect(linux.rpm.desktopTemplate).toBe("desktop/kodare.desktop");
    expect(linux.deb.desktopTemplate).toBe("desktop/kodare.desktop");
    const template = read("src-tauri/desktop/kodare.desktop");
    expect(template).toMatch(/^Exec=\{\{exec\}\}$/m);
    action(template, /^Exec=\{\{exec\}\} --decisions$/m);
  });

  it("the Flatpak / Snap entry and the local install have it too", () => {
    action(read("flatpak/app.kodare.Kodare.desktop"), /^Exec=kodare --decisions$/m);
    // The Snap rewrites the main Exec line only.
    expect(read("snap/snapcraft.yaml")).toContain("'/--decisions/!s|^Exec=.*|Exec=kodare %F|'");
    action(read("build/install-local.sh"), /^Exec=\$dest\/kodare --decisions"$/m);
  });
});
