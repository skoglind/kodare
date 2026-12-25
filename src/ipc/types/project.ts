import type { TerminalRole } from "./terminal";

export interface Layout {
  explorerWidth: number;
  documentsWidth: number;
  /** The upper (Claude Code) terminal's fraction of the terminal area. */
  terminalSplit: number;
  explorerVisible: boolean;
  documentsVisible: boolean;
  zoomedTerminal: TerminalRole | null;
}

/** The frontend's state in `.kodare/project.json`. Untrusted, like everything in the project. */
export interface ProjectState {
  layout: Layout;
  /** `aiwsExpanded`: the AI workspace node's folders. */
  explorer: { expanded: string[]; aiwsExpanded?: string[] };
  documents: { tabs: DocumentTab[]; active: number | null };
  terminals: Record<TerminalRole, { cwd: string | null }>;
  /** Most recent first, at most 50. */
  quickOpen: { recents: string[] };
  /** The tab may be anything. */
  workspace: { tab: string; collapsed: string[] };
  /** The tabs whose Advanced group is open ("global", "project"); unknown ids are ignored. */
  settingsView?: { advanced: string[] };
  /** Where the user was; checked by `state/keptView.ts`. */
  view?: unknown;
}

export interface DocumentTab {
  path: string;
  mode: string;
  scrollTop: number;
  preview?: boolean;
  /** The tree view's. */
  tree?: { all: boolean; flip: string[]; top: number };
  /** A view tab's id ("settings"); `path` is "" then. */
  view?: string;
  /** Absent: the project. A tab with a root this version does not know is dropped. */
  root?: string;
}

export interface OpenResult {
  /** The session id, used by all later calls; the existing one's when the project is open already. */
  id: string;
  /** Canonical. */
  root: string;
  name: string;
  projectId: string;
  persistent: boolean;
  state: ProjectState;
  notices: string[];
}

export interface RecentProject {
  root: string;
  exists: boolean;
}

/**
 * Bound to the project's UUID and this canonical root. A trusted project's HTML pages run and its links open
 * without a question; its Jira site and AI workspace need no confirmation.
 */
export interface ProjectTrust {
  trusted: boolean;
  root: string;
  /** A folder new to Kodare: Kodare writes nothing of its own there until it is trusted. */
  held: boolean;
  /** What went wrong as the trust let Kodare write there. */
  notices: string[];
}
