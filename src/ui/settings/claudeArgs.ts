// Claude Code's start arguments as one line of text (TASK-000114, `claude.args`): the Settings row shows the stored
// arguments the way one would type them and turns what is typed back into separate arguments. Simple quote rules, no
// shell: spaces separate arguments; '…' and "…" keep spaces and the other quote (no escapes inside either, nothing is
// expanded); quoted and plain parts next to each other make one argument (--name="a b"). The backend checks the result
// again (what it may hold, and what Settings may write, D-077).

/** The arguments in `text`, or why they cannot be read (a quote not closed). */
export function parseArgs(text: string): { args: string[] } | { error: string } {
  const args: string[] = [];
  let current: string | null = null;
  let i = 0;
  while (i < text.length) {
    const c = text.charAt(i);
    if (c === "'" || c === '"') {
      const end = text.indexOf(c, i + 1);
      if (end < 0) {
        const rest = text.slice(i, i + 21);
        return {
          error: `a ${c === "'" ? "single" : "double"} quote is not closed (${rest}${text.length > i + 21 ? "…" : ""})`,
        };
      }
      current = (current ?? "") + text.slice(i + 1, end);
      i = end + 1;
    } else if (/\s/.test(c)) {
      if (current !== null) args.push(current);
      current = null;
      i++;
    } else {
      current = (current ?? "") + c;
      i++;
    }
  }
  if (current !== null) args.push(current);
  return { args };
}

/** One argument as typed: plain when it has no space or quote; else quoted so that `parseArgs` gives it back. */
export function formatArg(arg: string): string {
  if (arg !== "" && !/[\s'"]/.test(arg)) return arg;
  if (!arg.includes("'")) return `'${arg}'`;
  if (!arg.includes('"')) return `"${arg}"`;
  // Both quotes: each run of text without a single quote in single quotes, each single quote in double quotes.
  return arg
    .split("'")
    .map((part) => (part === "" ? "" : `'${part}'`))
    .join(`"'"`);
}

/** The arguments as one line (`parseArgs(formatArgs(a))` gives `a` back). */
export const formatArgs = (args: readonly string[]): string => args.map(formatArg).join(" ");
