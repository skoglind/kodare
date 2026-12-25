// @vitest-environment node
// What stands in two places, mostly in two languages, and must be the same in both.
import { describe, expect, it } from "vitest";
import { openResult, settingsLoaded } from "../src/ipc/contract.sample";
import { TESTED_CLAUDE_CODE } from "../src/features/claude/claudeCompat";
import { DEFAULT_LAYOUT } from "../src/state/layout";
import { diagramsUrl } from "../src/state/platform";
import { SHORTCUT_IDS } from "../src/state/shortcuts";
import { ROW_HEIGHT } from "../src/ui/common/useRowWindow";
import { read, tauriConf } from "./helpers/repo";

/** A literal or a product of literals. */
function constant(path: string, name: string): number {
  const value = new RegExp(`const ${name}(?:: \\w+)? = ([\\d_.* ]+);`).exec(read(path))?.[1];
  if (value === undefined) throw new Error(`no number ${name} in ${path}`);
  return value
    .replaceAll("_", "")
    .split("*")
    .reduce((product, n) => product * Number(n), 1);
}

const CORE = "src-tauri/crates/kodare-core/src";
const LIMITS: [ts: string, tsName: string, rust: string, rustName: string][] = [
  ["src/features/tasks/store.ts", "TITLE_MAX", `${CORE}/tasks/file.rs`, "MAX_TITLE"],
  ["src/features/tasks/store.ts", "REASON_MAX", `${CORE}/tasks/file.rs`, "MAX_REASON"],
  ["src/features/tasks/store.ts", "COMMENT_MAX", `${CORE}/tasks/file.rs`, "MAX_LOG_TEXT"],
  [
    "src/features/decisions/answerRules.ts",
    "MAX_TEXT_BYTES",
    `${CORE}/decisions/validate.rs`,
    "MAX_TEXT_BYTES",
  ],
  ["src/features/pictures/PictureReview.tsx", "MAX_COMMENT", `${CORE}/pictures.rs`, "MAX_COMMENT"],
  ["src/state/persistence.ts", "MAX_RECENT", "src-tauri/src/app_state.rs", "MAX_RECENT"],
  ["src/features/jira/JiraSection.tsx", "JQL_MAX", `${CORE}/settings.rs`, "JQL_MAX"],
  ["src/ui/settings/PauseSection.tsx", "MAX", `${CORE}/settings.rs`, "PAUSE_MINUTES_MAX"],
  ["src/features/tasks/TaskRules.tsx", "MAX", `${CORE}/tasks/rules.rs`, "MAX_PER_AGENT"],
  ["src/features/claude/usageRules.ts", "USAGE_MAX_ROWS", `${CORE}/usage_rules.rs`, "MAX_ROWS"],
  ["src/features/claude/usageRules.ts", "USAGE_MAX_AGENTS", `${CORE}/usage_rules.rs`, "MAX_AGENTS"],
  ["src/terminal/liveTerminals.tsx", "FONT_SIZE_MIN", `${CORE}/settings.rs`, "FONT_SIZE_MIN"],
  ["src/terminal/liveTerminals.tsx", "FONT_SIZE_MAX", `${CORE}/settings.rs`, "FONT_SIZE_MAX"],
  ["src/ui/appearance.ts", "ZOOM_MIN", `${CORE}/settings.rs`, "ZOOM_MIN"],
  ["src/ui/appearance.ts", "ZOOM_MAX", `${CORE}/settings.rs`, "ZOOM_MAX"],
  ["src/ui/appearance.ts", "ZOOM_DEFAULT", `${CORE}/settings.rs`, "ZOOM_DEFAULT"],
];

describe("pairs held together", () => {
  it("a refusal of kodare-task names the setting as Settings does", () => {
    const ops = read(`${CORE}/tasks/ops.rs`).replace(/\\\n\s*/g, "");
    const named = [...ops.matchAll(/the user's setting \\"([^"\\]+)\\"/g)].map((m) => m[1]);
    expect(named).toHaveLength(2);
    for (const label of named)
      expect(read("src/features/tasks/TaskRules.tsx")).toContain(`label: "${label}"`);
  });

  it.each(LIMITS)("%s %s is the backend's", (ts, tsName, rust, rustName) => {
    expect(constant(ts, tsName)).toBe(constant(rust, rustName));
  });

  it("the frame that diagrams are drawn in is where the backend serves it", () => {
    const path = /DIAGRAMS: &str = "([^"]+)"/.exec(read("src-tauri/src/page.rs"))![1];
    const origins = read("src-tauri/src/platform/origins.rs");
    const pages = [...origins.matchAll(/ page: "([^"]+)"/g)].map((m) => `${m[1]}${path}`);
    expect(pages).toEqual([diagramsUrl(false), diagramsUrl(true)]);
  });

  it("the default layout and font size are the backend's", () => {
    expect({ ...openResult.state.layout, zoomedTerminal: null }).toEqual(DEFAULT_LAYOUT);
    const fontSize = /\{ fontSize: (\d+) \}/.exec(read("src/terminal/liveTerminals.tsx"))?.[1];
    expect(Number(fontSize)).toBe(settingsLoaded.settings.terminal.fontSize);
  });

  it("a shortcut can be changed in Settings and is accepted by the backend", () => {
    const list = /const SHORTCUT_IDS: &\[&str\] = &\[([^\]]*)\]/.exec(read(`${CORE}/settings.rs`));
    expect((list?.[1]?.match(/[\w.-]+/g) ?? []).sort()).toEqual([...SHORTCUT_IDS].sort());
  });

  it("the oldest Claude Code that gets its hooks is no newer than the tried one", () => {
    const claude = read("src-tauri/crates/kodare-terminals/src/agent/claude.rs");
    const oldest = /const OLDEST: &str = "([\d.]+)";/.exec(claude)![1]!;
    const newer = TESTED_CLAUDE_CODE.localeCompare(oldest, "en", { numeric: true });
    expect(newer, `${TESTED_CLAUDE_CODE} against ${oldest}`).toBeGreaterThanOrEqual(0);
  });

  it("the window's colour before its page is there, and the height of a row, are the theme's", () => {
    const theme = read("src/styles/theme.css");
    expect(theme).toContain(`--bg: ${tauriConf.app.windows[0].backgroundColor.toLowerCase()};`);
    expect(theme).toContain(`--row-height: ${ROW_HEIGHT}px;`);
  });
});
