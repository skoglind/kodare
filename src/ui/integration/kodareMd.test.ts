// KODARE.md's Kodare section (TASK-000069, AC-M8-03): the tables follow the code (drift tests), every topic of brief
// F1 §2.1 is covered, a compatibility version is named, and none of the user's private working method is in it (H6).
import { describe, expect, it } from "vitest";
import { modesOfName } from "../../state/documents";
import { DEFAULT_SHORTCUTS, SHORTCUT_IDS } from "../shortcuts";
import { readText } from "../../test/focusRing";
import { FILE_KINDS, KODARE_MD_VERSION, renderKodareMd, shortcutsTable } from "./kodareMd";

const TEMPLATE_PATH = "src-tauri/templates/kodare-md.md";

describe("KODARE.md's Kodare section (AC-M8-03)", () => {
  it("renders with no placeholder left, the AI workspace named and a compatibility version", () => {
    const md = renderKodareMd("workspace/");
    expect(md).not.toMatch(/\{\{|\}\}/);
    expect(md).toContain(`Compatibility: KODARE.md v${KODARE_MD_VERSION}`);
    expect(md).toContain("`workspace/worklog/worklog.md`");
    expect(md).not.toContain("workspace//");
    expect(renderKodareMd("../notes/ai")).toContain("`../notes/ai/decisions/README.md`");
    expect(md.endsWith("\n")).toBe(true);
    expect(md).not.toMatch(/<!-- KODARE:(BEGIN|END)/); // the block adds its own markers
  });

  it("names the Kodare layout's INDEX.md files, memory, worktrees and builds only in that layout (TASK-000080)", () => {
    const layout = renderKodareMd(".kodare", true);
    const classic = renderKodareMd("workspace");
    for (const md of [layout, classic]) {
      expect(md).not.toMatch(/\{\{|\}\}/);
      expect(md).toContain("## Working method");
      for (const rule of [
        "**Resume.**",
        "**One task at a time.**",
        "**Choices.**",
        "**Before a commit.**",
      ])
        expect(md).toContain(rule);
      expect(md).toContain("**Parallel agents.**");
      expect(md).toContain("**Clean up**");
    }
    expect(layout).toContain("`.kodare/INDEX.md` lists the folders");
    expect(layout).toContain("`.kodare/memory/`");
    expect(layout).toContain("`.kodare/worktrees/`");
    expect(layout).toContain("`.kodare/build/`");
    expect(layout).toContain("`.kodare/worklog/worklog.md`");
    expect(layout).not.toContain("README.md` lists the folders");
    expect(classic).toContain("`workspace/README.md` lists the folders");
    expect(classic).not.toMatch(/INDEX\.md|\.kodare\/memory|\.kodare\/worktrees|\.kodare\/build/);
  });

  it("drift: every default shortcut is in the table with its keys", () => {
    const table = shortcutsTable();
    for (const id of SHORTCUT_IDS) {
      const keys = DEFAULT_SHORTCUTS[id];
      if (keys === "") continue;
      expect(table, id).toContain(id === "selectProject" ? `${keys}+1…9` : `| ${keys} |`);
    }
  });

  it("drift: the template's own text names no keys that are not a default shortcut", async () => {
    const template = await readText(TEMPLATE_PATH);
    const combos = template.match(/\b(?:Ctrl|Alt|Shift|Super)\+[\w+]+/g) ?? [];
    const defaults = new Set(Object.values(DEFAULT_SHORTCUTS));
    for (const c of combos) expect(defaults.has(c), c).toBe(true);
  });

  it("drift: every file type's views match the code's modes", () => {
    for (const k of FILE_KINDS)
      for (const sample of k.samples)
        expect(modesOfName(sample), `${k.kind}: ${sample}`).toEqual(k.modes);
    // Every mode a file can have is described by some kind.
    const described = new Set(FILE_KINDS.flatMap((k) => k.modes));
    for (const name of ["a.md", "a.html", "a.svg", "a.png", "a.csv", ".env", "a.json", "a.rs"])
      for (const m of modesOfName(name)) expect(described.has(m), m).toBe(true);
  });

  it("covers every topic of brief F1 §2.1", () => {
    const md = renderKodareMd("workspace");
    const topics: [string, RegExp][] = [
      ["purpose and architecture", /Linux desktop IDE built around Claude Code/],
      ["project selection and root", /project root/],
      ["Explorer", /\*\*Explorer\*\*/],
      ["two independent terminals", /\*\*Two terminals\*\*[\s\S]*independent/],
      ["the upper Claude Code terminal", /\*\*Claude terminal\*\* \(upper\)/],
      ["the lower personal terminal", /\*\*personal terminal\*\* \(lower\)/],
      ["terminal lifecycle and folders", /working folder is tracked and restored/],
      ["documents and persistent tabs", /tabs that survive a restart/],
      ["Markdown Preview, Edit, raw", /Preview \(GitHub-flavoured/],
      ["inspection capabilities", /File types and their views/],
      ["resizable and hideable panels", /resized and hidden/],
      ["persistence", /opens them again at the\s+next start/],
      ["AI workspace configuration and resolution", /\*\*Where it is\.\*\*/],
      ["what belongs there and its structure", /\*\*What goes there\.\*\*/],
      ["documentation upkeep", /Keep documents current/],
      [
        "Decision Inbox purpose and when to ask",
        /## The Decision Inbox[\s\S]*When the user must decide/,
      ],
      [
        "formats, IDs, question types, required, statuses",
        /file formats, decision and question IDs, question types/,
      ],
      ["recommendations versus answers", /A recommendation is yours; an answer is only the user's/],
      ["blocking and non-blocking", /A blocking decision/],
      ["immutable decisions and answers", /never edited after they are written/],
      ["superseding", /superseding/],
      ["consuming answers", /kodare-decision wait/],
      ["representation in the IDE", /shows it in the Decision Inbox/],
      ["what the IDE does automatically", /\*\*Kodare does by itself:\*\*/],
      ["what Claude must do", /\*\*You do:\*\*/],
      ["what needs approval", /\*\*Needs the user's explicit approval:\*\*/],
      ["known limitations", /\*\*Limits\.\*\*/],
      ["security and file system", /\*\*Security and the file system\.\*\*/],
    ];
    for (const [topic, re] of topics) expect(md, topic).toMatch(re);
  });

  it("holds none of the user's private working method (H6)", async () => {
    let method: string;
    try {
      method = await readText(".kodare/workspace/requirements/sources/02-working-method.md");
    } catch {
      return; // the public repository has no private sources: nothing to compare
    }
    const template = await readText(TEMPLATE_PATH);
    const norm = (s: string) =>
      s
        .toLowerCase()
        .replace(/[^a-z0-9åäö]+/g, " ")
        .trim();
    const mine = norm(template);
    const paragraphs = method
      .split(/\n\s*\n/)
      .map(norm)
      .filter((p) => p.split(" ").length >= 8);
    for (const p of paragraphs) expect(mine.includes(p), p).toBe(false);
    // No sentence of twelve words or more either.
    const sentences = method
      .split(/(?<=[.!?])\s+|\n/)
      .map(norm)
      .filter((s) => s.split(" ").length >= 12);
    for (const s of sentences) expect(mine.includes(s), s).toBe(false);
  });
});
