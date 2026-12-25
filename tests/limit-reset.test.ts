// @vitest-environment node
// A limit reset is the user's to use, in Claude Code or on claude.ai. Nothing in Kodare names the command or the
// address that uses one, except the rule that refuses to type it and its tests. One file reads how many are left.
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import { read, root } from "./helpers/repo";

const text = (file: string) => read(file);
const REFUSE = [
  "src-tauri/crates/kodare-terminals/src/agent/claude/prompt.rs",
  "src-tauri/crates/kodare-terminals/src/pty/claude_input/rules.json",
  "src-tauri/crates/kodare-terminals/src/pty/claude_input/typing.rs",
];
const READS = "src-tauri/src/usage_resets.rs";

const naming = (what: RegExp) =>
  execFileSync("git", ["ls-files", "-z", "--", "src", "src-tauri"], { cwd: root, encoding: "utf8" })
    .split("\0")
    .filter((f) => /\.(?:tsx?|rs|json|toml|md|sh|ps1)$/.test(f) && what.test(text(f)))
    .sort();

it("nothing in Kodare can use a limit reset", () => {
  expect(naming(/limit-reset|oauth\/usage/i)).toEqual(REFUSE);
  expect(naming(/cedar_ember/i)).toEqual([READS]);
});

it("the file that reads what is left writes, runs and asks nothing", () => {
  const [code = ""] = text(READS).split("#[cfg(test)]");
  expect(code).not.toMatch(/fs::(?!metadata)|write|Command::|process|https?:|pty::/);
});
