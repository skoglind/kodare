import type { TextEncoding } from "../../ipc/types";

export const MIB = 1024 * 1024;

export const ENCODING_NAMES: Record<TextEncoding, string> = {
  "utf-16le": "UTF-16 LE",
  "utf-16be": "UTF-16 BE",
  "utf-8-invalid": "UTF-8 with invalid bytes",
  "windows-1252": "Windows-1252 (Latin-1)",
};

/** Git and the page protocol cover the project root only. */
export const NOT_IN_AIWS = "Not available for files of the AI workspace outside the project.";

export const FILE_CODES: Record<string, string> = {
  A: "added",
  M: "changed",
  D: "deleted",
  R: "renamed",
  C: "copied",
  T: "type changed",
};
