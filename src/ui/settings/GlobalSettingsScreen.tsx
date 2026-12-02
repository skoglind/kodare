// Settings with no folder open (T-INV-76, SET-06): Settings is a Documents tab of a project, so with no project the
// window shows the Global settings in the start screen's place (Ctrl+, or the start screen's Settings button) with a
// way back. Opening a folder replaces it with the project; a project's own settings stay in its Settings tab.
import { useEffect, useMemo, useRef } from "react";
import { SettingsView, type SettingsViewServices } from "./SettingsView";

export function GlobalSettingsScreen({
  services,
  onClose,
}: {
  /** The Settings view's services; their `project` part is not used here. */
  services: SettingsViewServices;
  /** Back to the start screen. */
  onClose(): void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  // Opened from the keyboard or the start screen: the focus goes to the way back, at the top of the view.
  useEffect(() => back.current?.focus(), []);
  const global = useMemo(() => ({ ...services, project: undefined }), [services]);
  return (
    <div className="global-settings" data-global-settings="">
      <div className="global-settings__bar">
        <button ref={back} type="button" className="global-settings__back" onClick={onClose}>
          ← Start screen
        </button>
        <span className="global-settings__note">
          No folder is open: these are the global settings, for every project.
        </span>
      </div>
      <div className="global-settings__body">
        <SettingsView services={global} />
      </div>
    </div>
  );
}
