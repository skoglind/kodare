// What the model of a terminal's screen is compared with (compare.mjs), and what it stands on.
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "../..");
export const COMPARED_FILE = path.join(import.meta.dirname, "compared.json");

const read = (file: string) => readFileSync(path.join(root, file), "utf8");

function crate(lock: string): string {
  const found = /name = "alacritty_terminal"\r?\nversion = "([^"]+)"/.exec(read(lock));
  return found?.[1] ?? `not in ${lock}`;
}

/** As locked: package, or the lock file of the program that has it, and version. */
export function versionsInUse(): Record<string, string> {
  const { packages } = JSON.parse(read("package-lock.json")) as {
    packages: Record<string, { version: string } | undefined>;
  };
  const npm = (name: string) => packages[`node_modules/${name}`]?.version ?? "not installed";
  return {
    "@xterm/xterm": npm("@xterm/xterm"),
    "@xterm/addon-unicode11": npm("@xterm/addon-unicode11"),
    "alacritty_terminal in the app": crate("src-tauri/Cargo.lock"),
    "alacritty_terminal in the comparison": crate("tests/terminal-screen/Cargo.lock"),
  };
}
