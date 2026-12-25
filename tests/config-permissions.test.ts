// @vitest-environment node
// What each window's page may call. A command more in a page's reach is a decision about the security boundary.
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { root, read, rust, rustFiles, security, APP_COMMANDS } from "./helpers/repo";

interface Capability {
  identifier: string;
  permissions: (string | { identifier: string })[];
  webviews?: string[];
  windows?: string[];
  remote?: unknown;
}
const capabilities: Capability[] = readdirSync(join(root, "src-tauri/capabilities")).map((f) =>
  JSON.parse(read(`src-tauri/capabilities/${f}`)),
);
const permissionsOf = (identifier: string) =>
  capabilities
    .find((c) => c.identifier === identifier)!
    .permissions.map((p) => (typeof p === "string" ? p : p.identifier));
const permission = (command: string) => `allow-${command.replaceAll("_", "-")}`;

/** The capability, its webview, and where its page's commands are picked. */
const SIDE_WINDOWS = [
  ["documents-window", "documents", "src/documentsWindow/bootstrapDocumentsWindow.ts"],
  ["decisions-window", "decisions", "src/features/decisions/inbox/bootstrapInbox.ts"],
  ["tasks-window", "tasks", "src/features/tasks/window/bootstrapTasksWindow.ts"],
] as const;

describe("permissions", () => {
  it("every registered command is gated, and granted to some window", () => {
    // Without the manifest, tauri-build lets every page call every command.
    expect(rust("src-tauri/build.rs")).toMatch(
      /\.app_manifest\(\s*tauri_build::AppManifest::new\(\)\s*\.commands\(commands\(\)\)/,
    );
    const granted = capabilities.flatMap((c) => permissionsOf(c.identifier));
    expect([...new Set(granted.filter((p) => p.startsWith("allow-")))].sort()).toEqual(
      APP_COMMANDS.map(permission).sort(),
    );
  });

  it("of Tauri's and the plugins' own commands, only these, and only in the main window", () => {
    const foreign = capabilities.flatMap((c) =>
      permissionsOf(c.identifier)
        .filter((p) => !p.startsWith("allow-"))
        .map((p) => `${c.identifier} ${p}`),
    );
    expect(foreign.sort()).toEqual([
      "default core:window:allow-is-fullscreen",
      "default core:window:allow-set-fullscreen",
      "default core:window:allow-title",
      "default dialog:allow-open",
    ]);
  });

  it("each capability is one webview's, and none is a remote origin's", () => {
    expect(capabilities.map((c) => [c.identifier, c.webviews, c.windows, c.remote]).sort()).toEqual(
      [["default", "main"], ...SIDE_WINDOWS]
        .map(([identifier, webview]) => [identifier, [webview], undefined, undefined])
        .sort(),
    );
    // Those written in tauri.conf.json would count too.
    expect((security.capabilities ?? []).filter((c: unknown) => typeof c === "object")).toEqual([]);
  });

  it("each side window may call exactly what its code calls", () => {
    const commands = new Map(
      [
        ...read("src/ipc/commands.ts").matchAll(
          /^ {2}(\w+):(?:(?!^ {2}\w+:)[\s\S])*?\bcall(?:<[^(]*>)?\(\s*"(\w+)"/gm,
        ),
      ].map((m) => [m[1]!, m[2]!] as const),
    );
    // What every window's page calls besides: the error log, the theme and that the user is there.
    const SHARED = ["diagnosticsLog", "appearanceListen", "userHere"];
    for (const [identifier, , file] of SIDE_WINDOWS) {
      const picked = /Ipc = Pick<\s*Ipc,([\s\S]*?)>;/.exec(read(file))?.[1] ?? "";
      const names = [...picked.matchAll(/"(\w+)"/g)].map((m) => m[1]!);
      expect(names.length, file).toBeGreaterThan(5);
      const called = [...names, ...SHARED].map((n) =>
        permission(commands.get(n) ?? `no command for ${n}`),
      );
      expect(permissionsOf(identifier).sort(), identifier).toEqual(called.sort());
    }
  });

  it("no side window reaches a terminal, the clipboard's content, a setting or the trust; only Documents reaches files", () => {
    const never =
      /^allow-(pty|terminal|settings-(set|write)|project-(trust-set|open|save|close)|clipboard-read|jira|github|statusline)/;
    for (const [identifier] of SIDE_WINDOWS)
      expect(
        permissionsOf(identifier).filter(
          (p) => never.test(p) || (identifier !== "documents-window" && p.startsWith("allow-fs-")),
        ),
        identifier,
      ).toEqual([]);
    expect(
      permissionsOf("documents-window").filter((p) =>
        /^allow-fs-(?!read|list-dir|backup|editorconfig)/.test(p),
      ),
    ).toEqual(["allow-fs-write-file"]);
  });

  it("the fs and shell plugins are never registered, and the asset protocol stays off", () => {
    // The dialog plugin compiles the fs plugin in, and adds picked folders to the asset protocol's scope.
    expect(read("src-tauri/Cargo.toml")).not.toMatch(/tauri-plugin-(fs|shell)|protocol-asset/);
    expect(rustFiles().map(read).join("\n")).not.toMatch(/tauri_plugin_(fs|shell)/);
    expect(JSON.stringify(security)).not.toMatch(/assetProtocol/);
  });
});
