// @vitest-environment node
// T-INV-56 — the configurable shortcuts are listed twice: in the UI (src/ui/shortcuts.ts) and in the backend's
// validation of `keyboard.shortcuts` (kodare-core settings::SHORTCUT_IDS). A shortcut missing from one side could not
// be changed, or its saved keys would refuse the whole map.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SHORTCUT_IDS } from "../src/ui/shortcuts";

const root = join(import.meta.dirname, "..");

describe("shortcut ids", () => {
  it("the UI and the backend list the same shortcuts", () => {
    const rust = readFileSync(join(root, "src-tauri/crates/kodare-core/src/settings.rs"), "utf8");
    const list = /pub const SHORTCUT_IDS: &\[&str\] = &\[([^\]]*)\]/.exec(rust)?.[1] ?? "";
    const ids = [...list.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThan(0);
    expect([...ids].sort()).toEqual([...SHORTCUT_IDS].sort());
  });
});
