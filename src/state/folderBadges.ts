// Folder badges in the Explorer (D-138, T-UX-02; built for T-LATER-03's well-known folders): short labels after a
// folder's name saying what the folder is — the AI workspace inside the project, a Git worktree with its branch. Each
// source gives badges by wire path; the tree shows the merged map. A row's badges are also read out (its label and
// tooltip), so a badge never carries meaning by colour alone.

/** How a badge looks: plain (what the folder is), accent (a name, e.g. the branch) or a caution (locked, prunable). */
export type BadgeTone = "plain" | "accent" | "caution";

export interface FolderBadge {
  label: string;
  tone: BadgeTone;
  /** Said in the row's tooltip and label instead of the label when given ("branch main"). */
  description?: string;
}

/** Badges by wire path; the same path's array keeps its identity while nothing changes (memoised rows). */
export type BadgeMap = ReadonlyMap<string, readonly FolderBadge[]>;

export const NO_BADGES: BadgeMap = new Map();

/** One map from several sources, in order (a path's badges are concatenated). */
export function mergeBadges(...maps: (BadgeMap | null | undefined)[]): BadgeMap {
  const present = maps.filter((m): m is BadgeMap => !!m && m.size > 0);
  if (present.length === 0) return NO_BADGES;
  if (present.length === 1) return present[0]!;
  const out = new Map<string, readonly FolderBadge[]>();
  for (const map of present)
    for (const [path, badges] of map) out.set(path, [...(out.get(path) ?? []), ...badges]);
  return out;
}

/** The words for a row's tooltip and accessible label: "AI workspace, branch main, linked worktree". */
export function badgeText(badges: readonly FolderBadge[]): string {
  return badges.map((b) => b.description ?? b.label).join(", ");
}

/**
 * Well-known folders (T-LATER-03, TASK-000032, D-329): a badge saying what a folder is, by its name at any depth — a
 * fixed list, never read from the project. Each name's array keeps its identity (memoised rows).
 */
const WELL_KNOWN: Readonly<Record<string, readonly FolderBadge[]>> = Object.fromEntries(
  (
    [
      [".kodare", "Kodare", "Kodare's project data"],
      [".git", "Git", "Git repository data"],
      [".claude", "Claude Code", "Claude Code's project settings"],
      [".github", "GitHub", "GitHub workflows and templates"],
      [".venv", "venv", "Python virtual environment"],
      ["venv", "venv", "Python virtual environment"],
      ["node_modules", "npm", "npm packages"],
      ["target", "build", "build output (Rust, Maven)"],
      [".vscode", "VS Code", "VS Code settings"],
      [".idea", "JetBrains", "JetBrains IDE settings"],
    ] as const
  ).map(([name, label, description]) => [
    name,
    Object.freeze([{ label, tone: "plain" as const, description }]),
  ]),
);

/** The well-known badge of a folder named `name`; null for any other name. */
export function wellKnownBadges(name: string): readonly FolderBadge[] | null {
  return Object.hasOwn(WELL_KNOWN, name) ? WELL_KNOWN[name]! : null;
}

/** A row's badges: those of its path (the AI workspace, a worktree), then its name's when it is a folder. */
export function rowBadges(
  map: BadgeMap,
  path: string,
  name: string,
  isFolder: boolean,
): readonly FolderBadge[] | null {
  const own = map.get(path) ?? null;
  const known = isFolder ? wellKnownBadges(name) : null;
  if (!known) return own;
  return own ? [...own, ...known] : known;
}
