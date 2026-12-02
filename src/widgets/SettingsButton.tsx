// A widget state that the settings fix offers a button to them (T-INV-38, WA-29, WB-34): "Open Jira settings" when Jira
// is not set up or refused the token, "Open Settings" when no widget is shown. It opens the Settings tab in the
// project's Documents on the right tab, scrolled to the section; activated from the keyboard, the focus moves to the
// section's heading (as the statusbar's fields do, T-INV-51). A pointer click leaves the focus to the focus-return
// rule (T-UX-01).
import type { ViewId } from "../state/documents";
import { requestSettingsTab } from "../ui/settings/fieldDrafts";
import type { SettingsLink } from "./registry";

/** Opens Settings at `link`'s section in project `projectId`; `keyboard`: the focus goes to the section's heading. */
export function openSettingsAt(
  openView: (view: ViewId) => void,
  projectId: string,
  link: SettingsLink,
  keyboard: boolean,
): void {
  openView("settings");
  requestSettingsTab(projectId, link.tab, { id: link.section, focus: keyboard });
}

/** The button; none without a way to open views (tests, a host without Documents). */
export function SettingsButton({
  projectId,
  openView,
  link,
}: {
  projectId: string;
  openView?: (view: ViewId) => void;
  link: SettingsLink;
}) {
  if (!openView) return null;
  return (
    <button
      type="button"
      className="widget__action"
      // `detail` is 0 for Enter / Space (no pointer click).
      onClick={(e) => openSettingsAt(openView, projectId, link, e.detail === 0)}
    >
      {link.label}
    </button>
  );
}
