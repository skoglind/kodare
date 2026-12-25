// A view is stored as the string `kind:argument` (project.json, the Documents window's messages);
// only this file takes it apart. The argument checks are the backend's.
import { validDecisionId } from "./decisions";
import { hasPlainParts } from "./paths";
import { shownBaseName } from "./wirePath";

export const validRepo = (repo: string): boolean =>
  /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_.][A-Za-z0-9_.-]{0,99}$/.test(repo) &&
  repo.split("/").every((p) => p !== "." && p !== "..");
export const validIssueKey = (key: string): boolean =>
  /^[A-Z][A-Z0-9_]{1,9}-[0-9]{1,10}$/.test(key);
export const validTaskId = (id: string): boolean => /^TASK-(?!000000)[0-9]{6}$/.test(id);
const validHash = (hash: string): boolean => /^[0-9a-f]{4,64}$/i.test(hash);

export type ViewId =
  | "settings"
  | `jira:${string}`
  | `github:${string}#${number}`
  | `decision:${string}`
  | `task:${string}`
  | `gitdiff:${string}`
  | `commit:${string}`
  | `githistory:${string}`
  | "decision-history"
  | "git-changes"
  | "usage-rules";

export type View =
  | { kind: "settings" }
  | { kind: "jira"; key: string }
  | { kind: "github"; repo: string; number: number }
  | { kind: "decision"; id: string }
  | { kind: "task"; id: string }
  | { kind: "gitdiff"; path: string }
  | { kind: "commit"; hash: string }
  | { kind: "githistory"; path: string }
  | { kind: "decision-history" }
  | { kind: "git-changes" }
  | { kind: "usage-rules" };

/** Null for an unknown kind, or an argument the backend would refuse. */
export function parseView(text: unknown): View | null {
  if (typeof text !== "string") return null;
  if (text === "settings") return { kind: "settings" };
  if (text === "decision-history") return { kind: "decision-history" };
  if (text === "git-changes") return { kind: "git-changes" };
  if (text === "usage-rules") return { kind: "usage-rules" };
  const colon = text.indexOf(":");
  if (colon < 0) return null;
  const arg = text.slice(colon + 1);
  switch (text.slice(0, colon)) {
    case "jira":
      return validIssueKey(arg) ? { kind: "jira", key: arg } : null;
    case "github": {
      const m = /^([^#]+)#([0-9]{1,10})$/.exec(arg);
      return m && validRepo(m[1]!) ? { kind: "github", repo: m[1]!, number: Number(m[2]) } : null;
    }
    case "decision":
      return validDecisionId(arg) ? { kind: "decision", id: arg } : null;
    case "task":
      return validTaskId(arg) ? { kind: "task", id: arg } : null;
    case "gitdiff":
      return arg !== "" && hasPlainParts(arg) ? { kind: "gitdiff", path: arg } : null;
    case "commit":
      return validHash(arg) ? { kind: "commit", hash: arg } : null;
    case "githistory":
      return arg === "" || hasPlainParts(arg) ? { kind: "githistory", path: arg } : null;
    default:
      return null;
  }
}

export function formatView(v: View): ViewId {
  switch (v.kind) {
    case "settings":
    case "decision-history":
    case "git-changes":
    case "usage-rules":
      return v.kind;
    case "jira":
      return `jira:${v.key}`;
    case "github":
      return `github:${v.repo}#${v.number}`;
    case "decision":
      return `decision:${v.id}`;
    case "task":
      return `task:${v.id}`;
    case "gitdiff":
      return `gitdiff:${v.path}`;
    case "commit":
      return `commit:${v.hash}`;
    case "githistory":
      return `githistory:${v.path}`;
  }
}

export function viewTitleOf(v: View): string {
  switch (v.kind) {
    case "settings":
      return "Settings";
    case "decision-history":
      return "All decisions";
    case "git-changes":
      return "Uncommitted";
    case "usage-rules":
      return "Usage rules";
    case "jira":
      return v.key;
    case "github":
      return `${v.repo.slice(v.repo.indexOf("/") + 1)}#${v.number}`;
    case "decision":
    case "task":
      return v.id;
    case "gitdiff":
      return `${shownBaseName(v.path)} (diff)`;
    case "commit":
      return v.hash.slice(0, 8);
    case "githistory":
      return v.path === "" ? "History" : `${shownBaseName(v.path)} (history)`;
  }
}

interface ViewKind {
  movable: boolean;
  /** Content from a remote service: a restored tab waits for a click. */
  remote: boolean;
}
const own: ViewKind = { movable: false, remote: false };
export const VIEW_KINDS: Record<View["kind"], ViewKind> = {
  settings: own,
  "decision-history": own,
  "git-changes": own,
  "usage-rules": own,
  decision: own,
  task: own,
  jira: { ...own, remote: true },
  github: { ...own, remote: true },
  gitdiff: { ...own, movable: true },
  commit: { ...own, movable: true },
  githistory: { ...own, movable: true },
};
export const viewHas = (text: unknown, flag: keyof ViewKind): boolean => {
  const v = parseView(text);
  return v !== null && VIEW_KINDS[v.kind][flag];
};
