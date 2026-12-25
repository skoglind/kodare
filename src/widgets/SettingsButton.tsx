import { Button } from "../ui/common/Button";
import type { ViewId } from "../state/documents";
import { requestSettingsTab } from "../ui/settings/fieldDrafts";
import type { SettingsLink } from "./registry";

export function openSettingsAt(
  openView: (view: ViewId) => void,
  projectId: string,
  link: Omit<SettingsLink, "label">,
  keyboard: boolean,
): void {
  openView("settings");
  requestSettingsTab(projectId, link.tab, { id: link.section, focus: keyboard });
}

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
    <Button
      // `detail` is 0 for Enter / Space (no pointer click).
      onClick={(e) => openSettingsAt(openView, projectId, link, e.detail === 0)}
    >
      {link.label}
    </Button>
  );
}
