// Settings is a Documents tab of a project: with no folder open the window shows the global ones in
// the start screen's place.
import { useEffect, useMemo, useRef } from "react";
import { Button } from "../common/Button";
import { SettingsView } from "./SettingsView";
import { type SettingsViewServices } from "./services";

export function GlobalSettingsScreen({
  services,
  onClose,
}: {
  /** Their `project` part is not used here. */
  services: SettingsViewServices;
  onClose(): void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  // Opened from the keyboard or the start screen: the focus goes to the way back, at the top of the
  // view.
  useEffect(() => back.current?.focus(), []);
  const global = useMemo(() => ({ ...services, project: undefined }), [services]);
  return (
    <div className="global-settings" data-global-settings="">
      <div className="global-settings__bar">
        <Button ref={back} onClick={onClose}>
          ← Start screen
        </Button>
      </div>
      <div className="global-settings__body">
        <SettingsView services={global} />
      </div>
    </div>
  );
}
