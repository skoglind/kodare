import type { RepoStatus } from "../ipc/types";
import { visible } from "../text/visible";

/** Null when there is nothing to say (detached, in sync). */
interface UpstreamState {
  /** "2 to push, 1 to pull", "no upstream", "origin/main is gone". */
  text: string;
  /** "↑2 ↓1", shown instead of the words; null: the words are shown. */
  short: string | null;
  /** The words and the upstream compared with, for the arrows. */
  title?: string;
  /** Marked when something waits, a warning when the upstream is gone. */
  tone: "pending" | "warning";
}

export function upstreamState(r: RepoStatus): UpstreamState | null {
  if (r.branch === null) return null;
  if (r.upstream === null) return { text: "no upstream", short: null, tone: "pending" };
  const upstream = visible(r.upstream);
  // An upstream set but gone from the remote: Git gives no counts (no `branch.ab` line).
  if (r.ahead === null || r.behind === null)
    return { text: `${upstream} is gone`, short: null, tone: "warning" };
  if (r.ahead === 0 && r.behind === 0) return null;
  const parts = [
    ...(r.ahead > 0 ? [{ arrow: `↑${r.ahead}`, words: `${r.ahead} to push` }] : []),
    ...(r.behind > 0 ? [{ arrow: `↓${r.behind}`, words: `${r.behind} to pull` }] : []),
  ];
  const text = parts.map((p) => p.words).join(", ");
  return {
    text,
    short: parts.map((p) => p.arrow).join(" "),
    title: `${text} (${upstream})`,
    tone: "pending",
  };
}
