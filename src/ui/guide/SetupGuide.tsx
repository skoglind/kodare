// Each step shows the very controls of Settings, so a choice is saved at once and skipping keeps
// what was chosen. Closing it any way records it as seen.
import { useAgent, wordsOf } from "../../state/agents";
import { shortcutLabel } from "../../state/shortcuts";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "../Dialog";
import { focusToRead } from "../useFocusCatch";
import { CLAUDE_ACCOUNT } from "../../text/claudeAccount";
import { Button } from "../common/Button";
import {
  createAutosave,
  SaveStatusContext,
  type OnState,
  type SaveStatus,
} from "../settings/fields";
import { GeneralSettings, type GeneralPart } from "../settings/GeneralSettings";
import { UsageSection } from "../settings/SettingsView";
import { type SettingsViewServices } from "../settings/services";

export interface GuideServices {
  /** Settings' services without a project. */
  settings: SettingsViewServices;
  /** Finished or skipped: not offered by itself again. */
  done(): Promise<void>;
}

const GUIDE_STEPS = ["welcome", "claude", "appearance", "done"] as const;
type GuideStep = (typeof GUIDE_STEPS)[number];

const titles = (agent: string): Record<GuideStep, string> => ({
  welcome: "Welcome to Kodare",
  claude: agent,
  appearance: "Appearance",
  done: "Done",
});

export function SetupGuide({
  services,
  onClose,
  onOpenFolder,
  start = "welcome",
}: {
  services: GuideServices;
  /** It is recorded as seen first. */
  onClose(): void;
  /** Without it the last step has Close only. */
  onOpenFolder?(): void;
  start?: GuideStep;
}) {
  const agent = useAgent(null);
  const title = titles(agent.name);
  const s = services.settings;
  const [step, setStep] = useState<GuideStep>(start);
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const onState: OnState = useCallback((state, at) => setStatus({ state, at }), []);
  const save = useMemo(() => createAutosave(s), [s]);
  const titleId = useId();
  const index = GUIDE_STEPS.indexOf(step);
  const heading = useRef<HTMLHeadingElement>(null);
  const read = useRef(step);
  // What is new stands above the button that was pressed.
  useEffect(() => {
    if (read.current === step) return;
    read.current = step;
    if (heading.current) focusToRead(heading.current);
  }, [step]);
  const close = (then?: () => void) => {
    void services.done().catch(() => undefined);
    onClose();
    then?.();
  };
  const general = (part: GeneralPart) => (
    <GeneralSettings services={s} save={save} onState={onState} part={part} />
  );
  const keys = shortcutLabel("openSettings");
  const body: Record<GuideStep, () => ReactNode> = {
    welcome: () => (
      <>
        <p>
          {agent.name} works in the terminal. Beside it, Kodare keeps three things in each project
          you set up:
        </p>
        <dl className="guide__parts">
          <dt>Tasks</dt>
          <dd>What is to be done, in your order. You and {agent.name} both add to them.</dd>
          <dt>Decisions</dt>
          <dd>What {agent.name} needs you to choose. It goes on with other work meanwhile.</dd>
          <dt>Worklog</dt>
          <dd>{agent.name}&apos;s own notes, so that the next session knows where it stopped.</dd>
        </dl>
        <p>
          To start, write a task and ask {agent.name} to take the top one. It does not begin by
          itself.
        </p>
      </>
    ),
    claude: () => (
      <>
        <p>
          Kodare runs {agent.name} in the upper terminal
          {agent.abilities.installs ? (
            <>, and offers to install it if it is missing. {CLAUDE_ACCOUNT}</>
          ) : (
            "."
          )}{" "}
          Another agent, such as Codex, can be chosen in Settings once it is installed.
        </p>
        {wordsOf(agent).ownSettings && general("agent")}
        {wordsOf(agent).ownSettings && s.usage && <UsageSection usage={s.usage} />}
      </>
    ),
    appearance: () => general("appearance"),
    done: () => (
      <>
        <p>
          Now open a project&apos;s folder. Kodare asks there whether you trust its files, and then
          whether to set it up.
        </p>
        <p>
          Your choices in this guide apply to every project. Change them in Settings
          {keys && ` (${keys})`}.
        </p>
      </>
    ),
  };
  const last = step === "done";
  return (
    <Dialog role="dialog" labelId={titleId} onEscape={() => close()} className="guide">
      <SaveStatusContext.Provider value={status}>
        <header className="guide__header">
          <h2 ref={heading} id={titleId} className="guide__title">
            {title[step]}
            <span className="visually-hidden">{`, step ${index + 1} of ${GUIDE_STEPS.length}`}</span>
          </h2>
          <span className="guide__progress" aria-hidden="true">
            {index + 1} / {GUIDE_STEPS.length}
          </span>
        </header>
        <ol className="guide__steps" aria-label="Steps">
          {GUIDE_STEPS.map((id, i) => (
            <li key={id}>
              <button
                type="button"
                className="guide__dot"
                aria-current={i === index ? "step" : undefined}
                title={title[id]}
                aria-label={title[id]}
                onClick={() => setStep(id)}
              />
            </li>
          ))}
        </ol>
        <div className="guide__body settings" data-guide-step={step}>
          {body[step]()}
        </div>
        <footer className="guide__footer">
          {!last && <Button onClick={() => close()}>Skip the guide</Button>}
          <span className="guide__spacer" />
          {index > 0 && <Button onClick={() => setStep(GUIDE_STEPS[index - 1]!)}>Back</Button>}
          {last ? (
            <>
              {onOpenFolder && (
                <Button kind="primary" onClick={() => close(onOpenFolder)}>
                  Open a folder…
                </Button>
              )}
              <Button kind={onOpenFolder ? "normal" : "primary"} onClick={() => close()}>
                Close
              </Button>
            </>
          ) : (
            <Button kind="primary" autoFocus onClick={() => setStep(GUIDE_STEPS[index + 1]!)}>
              Next
            </Button>
          )}
        </footer>
      </SaveStatusContext.Provider>
    </Dialog>
  );
}
