/**
 * What a wire path is relative to; `aiWorkspace` only when that folder lies outside the project (one inside is
 * addressed as `project`).
 */
export const ROOT_KINDS = ["project", "aiWorkspace"] as const;
export type RootKind = (typeof ROOT_KINDS)[number];

// A `path` is relative to its root, `/`-separated (`""` = the root). Names that are not UTF-8 travel in an encoded
// form, so treat paths as opaque keys: show the listing's `name`, and build a new path only as
// `${dirPath}/${typedName}`.

/** For a symbolic link, what it points to. */
export type EntryKind = "dir" | "file" | "other";

export interface DirEntry {
  /** For display (lossy for names that are not UTF-8). */
  name: string;
  path: string;
  kind: EntryKind;
  symlink: boolean;
  /** A link out of the root: shown dimmed, never opened or expanded. */
  outsideRoot: boolean;
  broken: boolean;
}

export interface DirListing {
  entries: DirEntry[];
  limited: boolean;
}

/** What a document was read as; compared before a save writes. */
export interface Baseline {
  /** Nanoseconds since the epoch, as a decimal string. */
  mtimeNs: string;
  size: number;
  sha256: string;
}

/** `utf-8-invalid`: UTF-8 with invalid bytes (shown as U+FFFD). `windows-1252` is the fallback. */
export type TextEncoding = "utf-16le" | "utf-16be" | "utf-8-invalid" | "windows-1252";

export type FileContent =
  | {
      kind: "text";
      text: string;
      editable: boolean;
      baseline: Baseline;
      /** The ID of a decision protocol file: read-only, opened in its decision view. */
      decision?: string;
      /** By its mode bits: the tab asks once before the first change. */
      readOnly?: boolean;
      /** Set when the file is not UTF-8: then it is shown read-only and never saved. */
      encoding?: TextEncoding;
      /** The size of a file over 50 MiB: only its first 5 MiB are shown, and the baseline is of that part. */
      truncated?: number;
    }
  | { kind: "image"; mime: string; size: number }
  | { kind: "tooLarge"; size: number }
  | { kind: "binary"; size: number };

/**
 * What `.editorconfig` says about one document; an absent field is not set. `charset` is a check only (Kodare
 * saves UTF-8). `files`: the farthest first. `problems`: what the size limits skipped.
 */
export interface EditorConfig {
  indentStyle?: "tab" | "space";
  /** 1–16. */
  indentSize?: number;
  /** 1–16. */
  tabWidth?: number;
  endOfLine?: "lf" | "crlf" | "cr";
  insertFinalNewline?: boolean;
  trimTrailingWhitespace?: boolean;
  charset?: string;
  files: string[];
  problems?: string[];
}

/** Changed: nothing written; `current` is null when the file was deleted. */
export type WriteOutcome =
  { kind: "saved"; baseline: Baseline } | { kind: "conflict"; current: Baseline | null };

export interface FileList {
  files: string[];
  /** More exist than were listed (50 000 cap). */
  limited: boolean;
}

/** A picture in the project's `.kodare/pictures/`. */
export interface Picture {
  /** From the project's root. */
  path: string;
  size: number;
  /** In ms. */
  savedAt: number;
  /** Never removed because of its age. */
  kept: boolean;
  /** The user's, of the picture as it is saved now. */
  review: PictureReview | null;
}

/** `sent`: the user sent it with a comment and judged nothing. */
export type PictureVerdict = "approved" | "rejected" | "sent";

export interface PictureReview {
  verdict: PictureVerdict;
  comment: string;
  /** Counted over the project's pictures; none is given twice. */
  version: number;
}

export interface PictureList {
  /** The newest first. */
  pictures: Picture[];
  /** How many older ones are not listed. */
  more: number;
  /** The newest version given to a verdict. */
  reviewed: number;
  /** Why the marks "kept" cannot be read; nothing is removed then. */
  problem: string | null;
}

/** Ranges are `[start, end)` in UTF-16 code units. */
export interface SearchHit {
  path: string;
  /** 1-based. */
  line: number;
  /** The first match. */
  column: [number, number];
  /** At most 200 characters around the first match. */
  snippet: string;
  /** Within `snippet`. */
  highlights: [number, number][];
  /** The snippet starts after / ends before the line's start / end. */
  cutStart: boolean;
  cutEnd: boolean;
}

export interface SearchQuery {
  text: string;
  matchCase: boolean;
  wholeWord: boolean;
  /** Else `text` is found as it is. */
  regex: boolean;
}

/** The text of a file open with unsaved changes, searched instead of the file. */
export interface UnsavedText {
  path: string;
  text: string;
}

export interface SearchDone {
  /** Stopped at 1 000 hits or at the file cap. */
  limited: boolean;
  /** Text files over 5 MB, not searched. */
  tooLarge: number;
  /** Stopped: the regular expression takes too long. */
  tooSlow: boolean;
  /** By a newer search or `searchCancel`. */
  cancelled: boolean;
}

/** Root-relative wire paths per project. */
export interface WatchBatch {
  /** `root` absent: the project's own. */
  projects: { id: string; root?: RootKind; paths: string[] }[];
  /** The global settings file changed. */
  globalSettings: boolean;
  /** Events were lost or too many to list: re-check everything shown. */
  rescan: boolean;
}

/** Batches of hits, then `done` once. */
export type SearchMessage = { hits: SearchHit[] } | { done: SearchDone };

/** In CSS pixels of the window. */
export interface Point {
  x: number;
  y: number;
}

/** The drop carries a single-use token, never an outside path. */
export type DropMessage =
  | { enter: { position: Point } }
  | { over: { position: Point } }
  | "leave"
  | { drop: { token: string; names: string[]; position: Point } }
  | { progress: { token: string; copied: number; total: number } };

export interface Copied {
  path: string;
  /** The links that could not be made there, from the copied entry's name on. */
  leftOut: string[];
}

export interface ImportResult {
  copied: string[];
  /** One message per item. */
  failed: string[];
  /** As in `Copied`. */
  leftOut: string[];
}

/**
 * `key`: the document within its project (`file:<root>:<path>` or `untitled:<title>`). `baseline`: the file the
 * edits are based on (null: untitled, or deleted on disk).
 */
export interface Draft {
  key: string;
  /** "form": a half-written answer, task or comment; `text` is the page's own JSON. */
  kind: "file" | "untitled" | "form";
  path: string | null;
  root: RootKind | null;
  title: string;
  text: string;
  baseline: Baseline | null;
  /** In ms since the epoch, set by the backend (0 when sent). */
  savedMs: number;
}

export interface BackupInfo {
  name: string;
  /** In ms since the epoch. */
  timeMs: number;
  size: number;
}

export interface FileStat {
  kind: EntryKind;
  size: number;
  mtimeNs: string;
}
