// Daily actions around a Jira issue (T-INV-41, WA-27): open it in the browser, copy its key, its link, a branch name
// or (in the document) the issue as Markdown for pasting into Claude Code. All local: nothing is sent to Jira. The
// browser is opened through `open_url` (the document-link gate); the clipboard through `clipboard_write`.
import { toIpcError } from "../../ipc/errors";
import type { JiraIssueDetail } from "../../ipc/types";
import type { MenuItem } from "../../ui/ContextMenu";
import type { NoticeLevel } from "../../state/notices";
import { visible } from "../git/visible";
import { validIssueKey } from "../../state/documents";

/** What the actions need; without `copy`, no copy items; without `openUrl`, no "Open in browser". */
export interface IssueActionServices {
  copy?(text: string): Promise<void>;
  openUrl?(url: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
}

/** The longest branch name made (characters, the key included). */
export const BRANCH_MAX = 60;

/**
 * A branch name for an issue: the key as Jira writes it (Jira links a branch to the issue by its key), then the summary
 * in kebab case — ASCII letters and digits only (accents dropped: "Åtgärda" → "atgarda"), cut at a word end within
 * [`BRANCH_MAX`]. `ABC-123-fix-the-login-page`; only the key when nothing of the summary is left.
 */
export function branchName(key: string, summary: string): string {
  const slug = summary
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug === "") return key;
  const room = BRANCH_MAX - key.length - 1;
  if (room <= 0) return key;
  if (slug.length <= room) return `${key}-${slug}`;
  const cut = slug.slice(0, room + 1);
  const end = cut.lastIndexOf("-");
  const short = (end > 0 ? cut.slice(0, end) : slug.slice(0, room)).replace(/-+$/, "");
  return `${key}-${short}`;
}

/** The issue as Markdown for another tool (Claude Code): key, summary, link, status and the description as Kodare shows
 * it (escaped Markdown converted from Jira's document). Hidden characters are made visible. */
export function issueMarkdown(issue: JiraIssueDetail): string {
  const lines = [`# ${issue.key}: ${visible(issue.summary)}`, ""];
  if (issue.url) lines.push(issue.url, "");
  const facts = [
    `Status: ${visible(issue.status)}`,
    issue.issueType && `Type: ${visible(issue.issueType)}`,
    issue.priority && `Priority: ${visible(issue.priority)}`,
  ].filter(Boolean);
  lines.push(facts.join(" · "), "");
  if (issue.description) lines.push(visible(issue.description), "");
  return lines.join("\n").trimEnd() + "\n";
}

/** Puts `text` on the clipboard and says so ("Copied the key ABC-1."), or why not. */
export function copyWith(services: IssueActionServices, text: string, what: string): void {
  if (!services.copy) return;
  services.copy(text).then(
    () => services.notify(`Copied ${what}.`, "info"),
    (e: unknown) => services.notify(`Could not copy ${what}: ${toIpcError(e).message}`, "error"),
  );
}

/** Opens `url` in the browser, or says why not. */
export function openWith(services: IssueActionServices, url: string, key: string): void {
  services
    .openUrl?.(url)
    .catch((e: unknown) =>
      services.notify(`Could not open ${key} in the browser: ${toIpcError(e).message}`, "error"),
    );
}

/** The menu items for an issue: "Open in browser" (when it has a link), "Copy key", "Copy link", "Copy branch name";
 * `markdown` adds "Copy as Markdown" (the document, which has the description). */
export function issueMenuItems(
  issue: { key: string; summary: string; url: string },
  services: IssueActionServices,
  markdown?: () => string,
): MenuItem[] {
  if (!validIssueKey(issue.key)) return [];
  const items: MenuItem[] = [];
  if (issue.url && services.openUrl)
    items.push({
      label: "Open in browser",
      onSelect: () => openWith(services, issue.url, issue.key),
    });
  if (services.copy) {
    items.push({
      label: "Copy key",
      onSelect: () => copyWith(services, issue.key, `the key ${issue.key}`),
    });
    if (issue.url)
      items.push({
        label: "Copy link",
        onSelect: () => copyWith(services, issue.url, `the link to ${issue.key}`),
      });
    items.push({
      label: "Copy branch name",
      onSelect: () => {
        const name = branchName(issue.key, issue.summary);
        copyWith(services, name, `the branch name ${name}`);
      },
    });
    if (markdown)
      items.push({
        label: "Copy as Markdown",
        onSelect: () => copyWith(services, markdown(), `${issue.key} as Markdown`),
      });
  }
  return items;
}
