// The Claude Code version Kodare was last checked against (T-INV-31b, D-300): its hooks, its dialogs and
// `claude agents --json` (the compatibility run, .kodare/workspace/quality/claude-code-compat-2026-11-30.md, harness
// tests/claude-compat/). Bump it with the next run of the harness. Named by the Claude widget when no hook event comes
// and by Settings › Claude Code CLI.

/** The Claude Code version Kodare was tested with. */
export const TESTED_CLAUDE_CODE = "2.1.332";

/** No hook event this long after Claude Code started: its hooks may not work (T-INV-31b, D-299). */
export const NO_HOOK_EVENT_MS = 30_000;
