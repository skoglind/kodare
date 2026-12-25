import type { RootKind } from "./files";

/** The initialization status file as the AI wrote it: untrusted. */
export interface InitStatusFile {
  version: number;
  state: "running" | "waiting" | "completed" | "failed";
  updatedAt: string;
  by: "kodare" | "cli";
  note?: string;
}

/** The frontend derives `interrupted`. */
export interface InitStatus {
  available: boolean;
  file:
    | { kind: "none" }
    | { kind: "valid"; file: InitStatusFile }
    | { kind: "unknown"; reason: string };
}

export interface RenderedPrompt {
  /** Relative to the project root. */
  path: string;
  /** The bundled version. */
  version: number;
  /** `{{name}}` placeholders Kodare does not fill (left as written). */
  unknown: string[];
}

/** `dir` and `created` are wire paths under `root`. */
export interface WorklogInfo {
  root: RootKind;
  dir: string;
  created: string[];
  /**
   * The folder as a line for Claude Code names it: relative to the project root inside it, else absolute; null
   * when not every component is a plain name (then no line names it).
   */
  promptDir: string | null;
}

export type AiwsSource = "project" | "builtin";

/**
 * `unconfirmed`: outside the project and not confirmed by the user yet. `refused`: a folder Kodare never uses as
 * an AI workspace; `caution` says why.
 */
export type AiwsState =
  "ok" | "missing" | "notADirectory" | "inaccessible" | "notWritable" | "unconfirmed" | "refused";

export interface AiwsStatus {
  /** As written (`../ai/p`, `~/notes`, `workspace`). */
  configured: string;
  source: AiwsSource;
  /** Absolute and normalized; passed back to say what the user saw. */
  path: string;
  /** Relative to the root when the folder is inside it. */
  wirePath: string | null;
  /** `path` as `~/…` when it is beneath the home folder. */
  homePath: string | null;
  insideRoot: boolean;
  state: AiwsState;
  /** Why the folder is refused, or a warning about a sensitive one that is still used. */
  caution: string | null;
  /**
   * By `<aiws>/.kodare/owner.json`; null while it is not looked at (any state but `ok` and `notWritable`, or a
   * folder that is or contains the project's).
   */
  owner: AiwsOwner | null;
  /** The location in use before the setting last changed, shown until `aiwsDismissPrevious`. */
  previous: AiwsPrevious | null;
  /** Another open project holds the folder's write lock; null when none does, or it is not looked at. */
  heldBy: AiwsHeldBy | null;
}

export interface AiwsHeldBy {
  /** Null when its record cannot be read. */
  projectRoot: string | null;
  name: string | null;
  pid: number | null;
  /** The same project, open in another Kodare process. */
  thisProject: boolean;
}

export interface AiwsPrevious {
  /** Absolute and normalized; passed back to `aiwsDismissPrevious`. */
  path: string;
  state: AiwsState;
  /** Its top-level entries without Kodare's `.kodare`, at most 1000; null when it is not listed. */
  entries: number | null;
}

/**
 * `moved`: this project's UUID at another root (moved or copied). `other`: another project uses the folder.
 * `unreadable`: the record is left as it is until "Take ownership".
 */
export type AiwsOwner =
  | { kind: "none" }
  | { kind: "self" }
  | { kind: "moved" }
  | { kind: "other"; projectId: string; projectRoot: string; name: string }
  | { kind: "unreadable"; reason: string };

/**
 * Why an existing entry was left alone. `differs`: its content is not the template's. `link`: not followed.
 * `notAFolder`: nothing beneath it was created.
 */
export type AiwsInitKept = "differs" | "link" | "notAFile" | "notAFolder" | "unreadable";

/** Paths are wire paths relative to `root`. */
export interface AiwsInitReport {
  root: RootKind;
  createdDirs: string[];
  createdFiles: string[];
  /** Templates already there unchanged, and the worklog, which is the user's once created. */
  existing: string[];
  /** Left unchanged. */
  userFiles: { path: string; reason: AiwsInitKept }[];
  /** An older version than the bundled one, left unchanged. */
  newerAvailable: { path: string; onDisk: number; bundled: number }[];
}

/** The bundled text for a rule file with an older stamp. */
export interface RuleUpdate {
  path: string;
  root: RootKind;
  onDisk: number;
  bundled: number;
  /** Not a text Kodare bundled: it may hold the user's, and is never replaced. */
  edited: boolean;
  /** Of the file as it was judged. */
  sha256: string;
  content: string;
}

/** As `managed::block::BlockState`. */
export type BlockState =
  | { kind: "notInstalled" }
  | { kind: "upToDate" }
  | { kind: "updateAvailable"; installed: number }
  | { kind: "userModified"; installed: number }
  | { kind: "newer"; installed: number }
  | { kind: "malformed"; reason: string }
  | { kind: "duplicate" };

export type BlockPlacement = "top" | "bottom";

/** `next`: the text after the install; null when Kodare does not write it. */
export interface BlockPlan {
  state: BlockState;
  next: string | null;
}
