// The backend names what is missing by its settings keys ("jira.url") or as "the API token": here
// it gets the Settings form's words.
import type { JiraError, JiraNotConfigured } from "../../ipc/types";
import type { SettingsLink } from "../../widgets/registry";

export const JIRA_SETTINGS: SettingsLink = {
  label: "Jira settings…",
  tab: "project",
  section: "settings-widget-jira",
};

/** An unknown one as it came: `visible()` is the caller's. */
function missingItem(item: string): string {
  if (item === "jira.url") return "the site";
  if (item === "jira.email") return "your e-mail";
  return item;
}

/** "the site, your e-mail and the API token" */
export function missingText(missing: readonly string[]): string {
  const items = missing.map(missingItem);
  if (items.length <= 1) return items[0] ?? "the connection";
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Each refused setting with the reader's reason, then what is missing. `visible()` is the caller's.
 */
export function notSetUpText(r: Pick<JiraNotConfigured, "missing" | "refused">): string {
  const parts = r.refused.map(
    (x) => `${missingItem(x.key)} was refused (${x.reason.trim().replace(/\.$/, "")})`,
  );
  if (r.missing.length > 0 || parts.length === 0)
    parts.push(`${missingText(r.missing)} ${r.missing.length > 1 ? "are" : "is"} missing`);
  return parts.join("; ");
}

/** One that has no words of its own keeps the backend's message. */
function failureText(error: JiraError, message: string): string {
  switch (error.kind) {
    case "unauthorized":
      return "E-mail or token refused";
    case "forbidden":
      return "Account has no permission";
    case "rateLimited":
      return `Rate limit: wait ${error.seconds} s`;
    case "server":
      return `Jira server error (${error.status})`;
    default:
      return message;
  }
}

/** Keeps the error's kind readable for the frame's button. */
export class JiraFailed extends Error {
  constructor(
    readonly error: JiraError,
    message: string,
  ) {
    super(failureText(error, message));
    this.name = "JiraFailed";
  }
}

/**
 * A refused e-mail and token (401), no permission (403) or a request Jira rejected (400: usually
 * the filter).
 */
export function settingsFix(error: JiraError): boolean {
  return error.kind === "unauthorized" || error.kind === "forbidden" || error.kind === "rejected";
}

/** Null: another error, or not a Jira answer. */
export function failureLink(failure: unknown): SettingsLink | null {
  return failure instanceof JiraFailed && settingsFix(failure.error) ? JIRA_SETTINGS : null;
}
