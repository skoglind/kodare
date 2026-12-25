import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { TerminalServiceView } from "../../ipc/types";
import { useAgent } from "../../state/agents";
import { announce } from "../announce";
import { Button } from "../common/Button";
import { ConfirmCard } from "../common/DialogCard";
import { Check, Sub, withState, type OnState, type Save } from "./fields";
import { GlobalOnClose } from "./OnCloseSection";
import type { SettingsViewServices } from "./services";

const KEY = "terminal.service";

function placeText({ place }: TerminalServiceView): string {
  switch (place.state) {
    case "here":
      return "The terminals run in Kodare itself.";
    case "later":
      return "The service starts with the first terminal.";
    case "service":
      return (
        `The terminals run in the service of Kodare ${place.build} (process ${place.pid}).` +
        // Without a systemd user manager.
        (place.apart ? "" : " The desktop may end it together with Kodare here.")
      );
    case "failed":
      return `The terminals run in Kodare itself, without the service: ${place.why}.`;
  }
}

const terminalsText = (n: number) => (n === 1 ? "1 terminal" : `${n} terminals`);

/** Read once at start, as safe rendering. */
export function TerminalServiceSection({
  services,
  save,
  onState,
}: {
  services: SettingsViewServices;
  save: Save;
  onState: OnState;
}) {
  const agent = useAgent(null).name;
  const value = useStore(services.store, (s) => s.settings?.terminal.service);
  const [view, setView] = useState<TerminalServiceView | null>(null);
  // The value this view was opened with: the one most likely in force.
  const [opened, setOpened] = useState(value);
  if (opened === undefined && value !== undefined) setOpened(value);
  const read = services.terminalService;
  const [looks, setLooks] = useState(0);
  const [ending, setEnding] = useState<TerminalServiceView["unseen"][number] | null>(null);
  /** The button that asked. */
  useEffect(() => {
    let gone = false;
    read?.().then(
      (v) => !gone && setView(v),
      // Without it there is only the switch to show, and not whether it can do anything.
      () => undefined,
    );
    return () => {
      gone = true;
    };
  }, [read, looks]);
  if (!view?.offered || value === undefined) return null;
  const end = ({ folder, sessions }: TerminalServiceView["unseen"][number]) => {
    setEnding(null);
    const again = () => setLooks((n) => n + 1);
    void services.endTerminals?.(sessions).then(
      () => {
        announce(`The terminals of ${folder} are ended`);
        again();
      },
      // They are still in the list.
      again,
    );
  };
  return (
    <Sub id="settings-terminals" title="Terminals">
      <Check
        label="Keep terminals running without the window"
        hint="Trial: they survive a crash of the window, and closing it if you choose so"
        at={KEY}
        value={value}
        onSave={(v) => void withState(onState, KEY, () => save(KEY, v))}
      />
      <p className="settings__note" role="status">
        {value === opened ? placeText(view) : "Restart Kodare to apply it."}
      </p>
      {value && <GlobalOnClose services={services} save={save} onState={onState} />}
      {view.unseen.length > 0 && (
        <>
          <p className="settings__note" id="settings-terminals-unseen">
            Terminals of projects that are not open here:
          </p>
          <ul className="settings__unseen" aria-labelledby="settings-terminals-unseen">
            {view.unseen.map((unseen) => {
              const { folder, sessions, doing } = unseen;
              return (
                <li key={sessions[0]}>
                  <span>{`${folder}: ${terminalsText(sessions.length)}, ${doing}`}</span>
                  <Button
                    aria-label={`End the terminals of ${folder}`}
                    onClick={() => setEnding(unseen)}
                  >
                    End
                  </Button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {ending && (
        <ConfirmCard
          modal
          className="settings__confirm"
          label="End the terminals"
          title={`End ${terminalsText(ending.sessions.length)} of ${ending.folder}?`}
          confirm="End them"
          onConfirm={() => end(ending)}
          onCancel={() => setEnding(null)}
        >
          <p>{`Now: ${ending.doing}. What runs there is stopped at once; ${agent} is not asked to save first.`}</p>
        </ConfirmCard>
      )}
    </Sub>
  );
}
