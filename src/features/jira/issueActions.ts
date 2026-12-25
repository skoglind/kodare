// All local: nothing is sent to Jira. The browser is opened through `open_url`, the clipboard
// through `clipboard_write`.
import { toIpcError } from "../../ipc/errors";
import type { JiraIssueDetail } from "../../ipc/types";
import type { MenuItem } from "../../ui/ContextMenu";
import type { NoticeLevel } from "../../state/notices";
import { copyWithNotice } from "../../ui/notify";
import { visible } from "../../text/visible";
import { validIssueKey } from "../../state/documents";

/** Without `copy`, no copy items; without `openUrl`, no "Open in browser". */
export interface IssueActionServices {
  copy?(text: string): Promise<void>;
  openUrl?(url: string): Promise<void>;
  notify(text: string, level?: NoticeLevel): void;
}

/** Characters, the key included. */
const BRANCH_MAX = 60;

/**
 * The key as Jira writes it (Jira links a branch to the issue by its key), then the summary in
 * kebab case, ASCII only ("Åtgärda" → "atgarda"), cut at a word end; only the key when nothing of
 * the summary is left.
 */
function branchName(key: string, summary: string): string {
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

/**
 * For another tool (Claude Code): the description is the escaped Markdown Kodare shows; hidden
 * characters are made visible.
 */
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

/** Or says why not. */
export function openWith(services: IssueActionServices, url: string, key: string): void {
  services
    .openUrl?.(url)
    .catch((e: unknown) =>
      services.notify(`Could not open ${key} in the browser: ${toIpcError(e).message}`, "error"),
    );
}

/** `markdown` adds "Copy as Markdown" (the document, which has the description). */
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
      onSelect: () => copyWithNotice(services, issue.key, `the key ${issue.key}`),
    });
    if (issue.url)
      items.push({
        label: "Copy link",
        onSelect: () => copyWithNotice(services, issue.url, `the link to ${issue.key}`),
      });
    items.push({
      label: "Copy branch name",
      onSelect: () => {
        const name = branchName(issue.key, issue.summary);
        copyWithNotice(services, name, `the branch name ${name}`);
      },
    });
    if (markdown)
      items.push({
        label: "Copy as Markdown",
        onSelect: () => copyWithNotice(services, markdown(), `${issue.key} as Markdown`),
      });
  }
  return items;
}
