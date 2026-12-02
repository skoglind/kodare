// What Jira needs set up, in the Settings form's words (T-INV-38, WA-29): the backend names what is missing by its
// settings keys ("jira.url", "jira.email") or as "the API token"; the widget, the issue document and the status menu
// say "the site", "your e-mail" and "the API token" instead, and offer "Open Jira settings" for the states the settings
// fix (not set up, a site to confirm, a refused token or filter).
// TASK-000060 (F-M11-R-08): a site or e-mail the settings reader refused is named as refused, with the reader's
// reason, not as missing (`notSetUpText`).
import type { JiraError, JiraNotConfigured } from "../../ipc/types";
import type { SettingsLink } from "../registry";

/** The Jira section of Settings › Project (the Jira widget's subgroup). */
export const JIRA_SETTINGS: SettingsLink = {
  label: "Open Jira settings",
  tab: "project",
  section: "settings-widget-jira",
};

/** One missing item in the form's words; an unknown one as it came (`visible()` is the caller's). */
function missingItem(item: string): string {
  if (item === "jira.url") return "the site";
  if (item === "jira.email") return "your e-mail";
  return item;
}

/** "the site, your e-mail and the API token". */
export function missingText(missing: readonly string[]): string {
  const items = missing.map(missingItem);
  if (items.length <= 1) return items[0] ?? "the connection";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Why Jira is not set up: each refused setting with the reader's reason, then what is missing — "the site was
 * refused (…/settings.json: jira.url must be an https:// address; using the default); the API token is missing"
 * (`visible()` is the caller's). */
export function notSetUpText(r: Pick<JiraNotConfigured, "missing" | "refused">): string {
  const parts = r.refused.map(
    (x) => `${missingItem(x.key)} was refused (${x.reason.trim().replace(/\.$/, "")})`,
  );
  if (r.missing.length > 0 || parts.length === 0)
    parts.push(`${missingText(r.missing)} ${r.missing.length > 1 ? "are" : "is"} missing`);
  return parts.join("; ");
}

/** A failed Jira answer as the widget's source throws it: the error's kind stays readable (the frame's button). */
export class JiraFailed extends Error {
  constructor(
    readonly error: JiraError,
    message: string,
  ) {
    super(message);
    this.name = "JiraFailed";
  }
}

/** Whether the settings fix this failure: a refused e-mail and token (401), no permission (403) or a request Jira
 * rejected (400: usually the filter). */
export function settingsFix(error: JiraError): boolean {
  return error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "rejected";
}

/** The button for a thrown failure, or null (another error, or not a Jira answer). */
export function failureLink(failure: unknown): SettingsLink | null {
  return failure instanceof JiraFailed && settingsFix(failure.error) ? JIRA_SETTINGS : null;
}
