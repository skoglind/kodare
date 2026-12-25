// Kodare sets Claude Code's theme to match its own: a run with the real HOME puts the user's choice
// back.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const file = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "settings.json");

const read = (): Record<string, unknown> | null => {
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
};

export function keepClaudeTheme(): () => void {
  const before = read();
  const restore = () => {
    const after = read();
    if (before === null || after === null || after.theme === before.theme) return;
    writeFileSync(file, `${JSON.stringify({ ...after, theme: before.theme }, null, 2)}\n`);
  };
  // Ctrl+C too: WebdriverIO ends every signal in an exit.
  process.once("exit", restore);
  return restore;
}
