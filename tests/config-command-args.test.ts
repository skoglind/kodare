// @vitest-environment node
// Rust commands against their TypeScript callers, read from the sources.
import { describe, expect, it } from "vitest";
import { read, rust, rustFiles, APP_COMMANDS } from "./helpers/repo";

interface RustCommand {
  name: string;
  /** camelCase argument name → Rust type. */
  params: Map<string, string>;
}

/** Splits `a: X<'_, Y>, b: Z` at top-level commas. */
function splitTopLevel(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of list.replaceAll("=>", "")) {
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

/** `call<T>("cmd", { a, b: x })` in src/ipc/commands.ts → cmd → key → the expression sent for it. */
const tsCalls = new Map(
  [...read("src/ipc/commands.ts").matchAll(/call<.*>\("(\w+)"(?:,\s*\{([^}]*)\})?\)/g)].map((m) => [
    m[1]!,
    new Map(
      splitTopLevel(m[2] ?? "").map((p) => {
        const [key, value] = p.split(/:(.*)/s).map((x) => x.trim());
        return [key!, value ?? key!];
      }),
    ),
  ]),
);

describe("command arguments", () => {
  it("each TypeScript wrapper sends exactly the arguments its Rust command takes", () => {
    expect(rustCommands.map((c) => c.name).sort()).toEqual([...APP_COMMANDS].sort());
    for (const command of rustCommands) {
      const sent = [...(tsCalls.get(command.name)?.keys() ?? ["no such call"])];
      expect(sent.sort(), command.name).toEqual([...command.params.keys()].sort());
    }
    expect([...tsCalls.keys()].sort()).toEqual([...APP_COMMANDS].sort());
  });

  it("each argument is the wrapper's parameter of the same name, so two strings cannot be swapped", () => {
    const other = [...tsCalls].flatMap(([command, args]) =>
      [...args]
        .filter(([key, value]) => !new RegExp(`\\b${key}\\b`).test(value))
        .map(([key]) => `${command}.${key}`),
    );
    // Their channels go to the two methods of a `handlers` parameter.
    expect(other).toEqual(["pty_spawn.onOutput", "pty_attach.onOutput", "search_start.onHits"]);
  });

  // All an fs command may take besides id + path: a second path that is decoded and guarded (`toDir`), a single
  // validated name, the text, its baseline, flags, and the root (an enum, never a path).
  const FS_EXTRA_PARAMS: Record<string, string> = {
    toDir: "String",
    root: "Option<RootKind>",
    toRoot: "Option<RootKind>",
    token: "String",
    name: "String",
    newName: "String",
    content: "String",
    expected: "Option<ExpectedBaseline>",
    force: "bool",
    asText: "Option<bool>",
    knownSha256: "Option<String>",
    noBackup: "Option<bool>",
  };

  it("every fs command takes a project id and a relative path, and no other path or string", () => {
    const fs = rustCommands.filter((c) => c.name.startsWith("fs_"));
    expect(fs.length).toBeGreaterThan(10);
    // No path: they always start at the root. fs_import_drop takes a token: its sources are recorded by the backend.
    const WHOLE_PROJECT = ["fs_list_files", "fs_import_drop"];
    for (const c of fs) {
      expect(c.params.get("id"), c.name).toBe("String");
      expect(c.params.get("path"), c.name).toBe(
        WHOLE_PROJECT.includes(c.name) ? undefined : "String",
      );
      const others = [...c.params].filter(([n]) => n !== "id" && n !== "path");
      for (const [n, t] of others) expect(t, `${c.name}.${n}`).toBe(FS_EXTRA_PARAMS[n]);
    }
  });

  it("outside fs, only these commands take a path", () => {
    const withPath = rustCommands
      .filter((c) => !c.name.startsWith("fs_"))
      .filter((c) => [...c.params.keys()].some((n) => /path|dir|file/i.test(n)));
    expect(withPath.map((c) => c.name).sort()).toEqual([
      "aiws_create",
      "aiws_dismiss_previous",
      "aiws_init_structure",
      // Only compared with the paths of the rule files that have an update.
      "aiws_rule_update_render",
      "aiws_take_ownership",
      "git_blame",
      // Named to Git as a `:(top,literal)` pathspec of a commit's trees: no work-tree file is read.
      "git_commit_diff",
      "git_diff",
      // Guarded as git_diff (folders too); empty for the project folder.
      "git_history",
      // Under a worktree outside the project that `git worktree list` names now and whose own `.git` claims it;
      // guarded under it like a project root.
      "git_worktree_reveal",
      // Checked (relative, inside the project) and handed to the main window, which reads it through the guard.
      "inbox_open_file",
      "page_open_external",
      // Only a file directly in `.kodare/pictures/`, looked up beneath the folder; nothing in it is read or written.
      "pictures_keep",
      "pictures_review",
      "project_open",
      "reveal_in_file_manager",
      "terminal_cd",
      "watch_set",
    ]);
  });
});

describe("settings lists agree between Rust and TypeScript", () => {
  const list = (src: string, name: string) => {
    const body = src.slice(src.indexOf(`pub const ${name}`));
    return [...body.slice(0, body.indexOf("];")).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  };
  /** The rows of `KEYS` with a scope that `may`. */
  const keysOf = (src: string, may: (scope: string) => boolean) => {
    const body = src.slice(src.indexOf("const KEYS:"));
    return [...body.slice(0, body.indexOf("];")).matchAll(/\("([^"]+)", Scope::(\w+),/g)]
      .filter((m) => may(m[2]!))
      .map((m) => m[1]);
  };
  const members = (src: string, type: string) => {
    const body = src.slice(src.indexOf(`export type ${type}`));
    return [...body.slice(0, body.indexOf(";")).matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  };
  it("writable keys and widget ids", () => {
    const settings = rust("src-tauri/crates/kodare-core/src/settings.rs");
    const types = read("src/ipc/types/settings.ts");
    expect(members(types, "WritableSetting").sort()).toEqual(
      keysOf(settings, (s) => s !== "Locked" && s !== "Project").sort(),
    );
    expect(members(types, "ProjectWritableSetting").sort()).toEqual(
      keysOf(settings, (s) => s === "Override" || s === "Project").sort(),
    );
    const tsIds = members(types, "WidgetId");
    expect(tsIds).toEqual(list(settings, "WIDGET_IDS"));
    // Every widget once, in the same order, off where the backend's default is off.
    const defaults = read("src/state/settingsStore.ts");
    const entries = [...defaults.matchAll(/\{ id: "([A-Za-z]+)", visible: (true|false) \}/g)];
    expect(entries.map((m) => m[1])).toEqual(tsIds);
    expect(entries.filter((m) => m[2] === "false").map((m) => m[1])).toEqual(
      list(settings, "WIDGETS_OFF_BY_DEFAULT"),
    );
  });
});
