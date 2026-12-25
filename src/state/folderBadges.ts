// Badges are read out too (the row's label and tooltip): never a meaning by colour alone.

export type BadgeTone = "plain" | "accent" | "caution";

export interface FolderBadge {
  label: string;
  tone: BadgeTone;
  description?: string;
}

/** The same path's array keeps its identity while nothing changes (memoised rows). */
export type BadgeMap = ReadonlyMap<string, readonly FolderBadge[]>;

export const NO_BADGES: BadgeMap = new Map();

export function mergeBadges(...maps: (BadgeMap | null | undefined)[]): BadgeMap {
  const present = maps.filter((m): m is BadgeMap => !!m && m.size > 0);
  if (present.length === 0) return NO_BADGES;
  if (present.length === 1) return present[0]!;
  const out = new Map<string, readonly FolderBadge[]>();
  for (const map of present)
    for (const [path, badges] of map) out.set(path, [...(out.get(path) ?? []), ...badges]);
  return out;
}

export function badgeText(badges: readonly FolderBadge[]): string {
  return badges.map((b) => b.description ?? b.label).join(", ");
}

/**
 * A fixed list, never read from the project. Each name's array keeps its identity (memoised rows).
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

function wellKnownBadges(name: string): readonly FolderBadge[] | null {
  return Object.hasOwn(WELL_KNOWN, name) ? WELL_KNOWN[name]! : null;
}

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
