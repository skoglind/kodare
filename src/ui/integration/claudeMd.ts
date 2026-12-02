// The project's CLAUDE.md block (M8, REQ-INT-04, AC-M8-05; TASK-000070, D-320): a short managed block (`kodare`, at
// the end of the user's CLAUDE.md, ADR-0008) that points Claude Code to KODARE.md, the effective AI workspace, its
// decisions, tasks and worklog. The rest of CLAUDE.md is the user's and is never touched.

export const CLAUDE_MD_BLOCK = "kodare";
/** Raise with every change of the block's text. */
export const CLAUDE_MD_VERSION = 1;

/** Where the AI workspace is, as the block names it. */
export interface BlockAiws {
  /** As seen from the project root: its folder inside it, else the value as configured (`../ai`, `~/notes`, `/abs`). */
  dir: string;
  /** Outside the project root: the path may differ on another machine. */
  outside: boolean;
  /** The Kodare layout (TASK-000080): the block is in `.claude/CLAUDE.md` and imports `.kodare/KODARE.md`. */
  layout?: boolean;
}

/**
 * The AI workspace's folder as KODARE.md and CLAUDE.md name it (REQ-INT-08, DEC-000015 `aiws_path`): relative to the
 * project root when it is inside it; outside it `~/…` beneath the home folder, else absolute — never a relative
 * `../…` value, which Claude would resolve from wherever the file is read.
 */
export function blockAiwsDir(aiws: {
  insideRoot: boolean;
  wirePath: string | null;
  homePath: string | null;
  path: string;
  configured: string;
}): string {
  const dir = aiws.insideRoot ? (aiws.wirePath ?? aiws.configured) : (aiws.homePath ?? aiws.path);
  return dir || "workspace";
}

/** Where KODARE.md and the CLAUDE.md holding Kodare's block are, relative to the project root (TASK-000080). */
export function integrationPaths(layout: boolean): { kodareMd: string; claudeMd: string } {
  return layout
    ? { kodareMd: ".kodare/KODARE.md", claudeMd: ".claude/CLAUDE.md" }
    : { kodareMd: "KODARE.md", claudeMd: "CLAUDE.md" };
}

/** The block's body (lines end with `\n`; the block adds its markers). */
export function renderClaudeMd({ dir, outside, layout = false }: BlockAiws): string {
  const d = dir.replace(/\/+$/, "") || "workspace";
  // In the Kodare layout the block is `.claude/CLAUDE.md`'s, and Claude Code resolves the import from that folder.
  const intro = layout
    ? [
        "This project is worked on in Kodare. Its instructions for AI agents — the IDE, the AI workspace, the Decision",
        "Inbox, the working method and what needs the user's approval — are `.kodare/KODARE.md`, imported here:",
        "",
        "@../.kodare/KODARE.md",
        "",
        `- AI workspace: \`${d}/\` — read \`${d}/INDEX.md\` and each folder's \`INDEX.md\` before its files.`,
      ]
    : [
        "This project is worked on in Kodare. Read `KODARE.md` in the project root first: it describes the IDE, the AI",
        "workspace, the Decision Inbox and what needs the user's approval.",
        "",
        `- AI workspace: \`${d}/\`${outside ? " (outside the project folder; on another machine it may be elsewhere)" : ""}.`,
      ];
  const lines = [
    "## Kodare",
    "",
    ...intro,
    `- Decisions: \`${d}/decisions/\` — ask the user with \`kodare-decision\`; the rules are \`${d}/decisions/README.md\`.`,
    `- Tasks: \`${d}/tasks/\` — use \`kodare-task\`; the rules are \`${d}/tasks/README.md\`. Never reorder the backlog.`,
    `- Worklog: \`${d}/worklog/worklog.md\` — read its "Current state" first and keep it current; the rules are`,
    `  \`${d}/worklog/README.md\`.`,
  ];
  return `${lines.join("\n")}\n`;
}
