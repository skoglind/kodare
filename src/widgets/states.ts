// One wording for the states the widgets share (T-INV-45, WA-38; the conventions in
// `.kodare/workspace/project/architecture.md`, "Widget conventions"): loading, a failed refresh with data shown, Git
// missing or no repository, how old the data is, and how to ask again. A widget's own states (a missing CLI, a site to
// confirm) say what is missing in its own words and end with what to do.
import { visible } from "./git/visible";

export const LOADING_TEXT = "Loading…";
export const REFRESH_TEXT = "Refresh";
export const REFRESHING_TEXT = "Refreshing…";
/** How a state names the refresh button after what to do first ("…, then press Refresh (⟳)."). */
export const THEN_REFRESH = "then press Refresh (⟳)";
export const NOT_REPOSITORY_TEXT = "This folder is not in a Git repository.";

/** Git is missing: what it would have shown ("the status", "the commits"). */
export const gitMissingText = (what: string): string =>
  `Git was not found on PATH. Install Git to see ${what}.`;

/** "just now", "3 min ago", "2 h ago", "4 days ago". */
export function ageText(ms: number): string {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? "1 day ago" : `${d} days ago`;
}

/** "Updated 3 min ago" — when the data shown was read. */
export const updatedText = (ageMs: number): string => `Updated ${ageText(Math.max(0, ageMs))}`;

/** A refresh failed while data is shown: the data stays, with its age (AC-M9-07). The error is from outside
 * (`visible`). */
export const staleText = (error: string, ageMs: number): string =>
  `Could not refresh: ${visible(error)}. Showing what was read ${ageText(Math.max(0, ageMs))}.`;

/** The refresh button's tooltip: what it does and when the data was read (WA-37, WB-33). */
export function refreshTitle(refreshing: boolean, updatedAt: number | null, now: number): string {
  if (refreshing) return REFRESHING_TEXT;
  return updatedAt === null
    ? REFRESH_TEXT
    : `${REFRESH_TEXT} (${updatedText(now - updatedAt).toLowerCase()})`;
}
