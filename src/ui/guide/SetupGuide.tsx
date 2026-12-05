// The setup guide (TASK-000087, DEC-000041): a modal that walks through the global settings and the widgets, step by
// step — Welcome, Claude Code, Appearance, Terminals, Decisions and tasks, Widgets, GitHub and Jira (optional), Updates,
// Done. Offered by itself at a first start (no app.json and no settings.json; the backend says so); run again from
// Settings' header (Setup guide…) and the start screen. Each step shows the very controls of Settings (GeneralSettings'
// parts, the Claude Code sections), so a choice is saved at once, as there; skipping keeps what was chosen. Closing it any way —
// Finish, Skip the guide, Escape — records it as seen.
import { useCallback, useId, useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import type { WidgetId, WidgetSetting } from "../../ipc/types";
import { toIpcError } from "../../ipc/errors";
import { DEFAULT_WIDGETS } from "../../state/settingsStore";
import { visible } from "../../widgets/git/visible";
import { Dialog } from "../Dialog";
import { DialogButton } from "../common/DialogCard";
import {
  createAutosave,
  Field,
  GeneralSettings,
  SaveStatusContext,
  type GeneralPart,
  type OnState,
  type SaveStatus,
} from "../settings/GeneralSettings";
import {
  ClaudeSection,
  UsageSection,
  WIDGET_TITLES,
  type SettingsViewServices,
} from "../settings/SettingsView";

export interface GuideServices {
  /** The global settings (Settings' services without a project). */
  settings: SettingsViewServices;
  /** Saves the Jira API token for `host` (the global site); without it the step names Settings instead. */
  jiraTokenSet?(token: string, host: string): Promise<unknown>;
  /** The guide was finished or skipped: not offered by itself again. */
  done(): Promise<void>;
}

/** What each widget shows and needs, in one line (the Widgets step). */
export const WIDGET_ABOUT: Record<WidgetId, string> = {
  decisions: "Decisions Claude Code asks you to make, and their answers.",
  tasks: "The tasks in progress, blocked, in review and next.",
  jira: "Your Jira issues (needs a Jira site and an API token).",
  github: "Pull requests and notifications (needs the GitHub CLI, gh, signed in).",
  git: "The branch, changes and history of the project's repositories.",
  agents: "Claude Code sessions and agents running on this machine.",
  claude: "What Claude Code is doing now in this project.",
  activity: "What happened in the project: saves, decisions, deliveries.",
  changelog: "The project's changelog entries.",
  tasksTab: "A tab with all the tasks.",
  decisionsTab: "A tab with all the decisions.",
};

export const GUIDE_STEPS = [
  "welcome",
  "claude",
  "appearance",
  "terminals",
  "aiWorkspace",
  "widgets",
  "connections",
  "updates",
  "done",
] as const;
export type GuideStep = (typeof GUIDE_STEPS)[number];

const TITLES: Record<GuideStep, string> = {
  welcome: "Welcome to Kodare",
  claude: "Claude Code",
  appearance: "Appearance",
  terminals: "Terminals",
  aiWorkspace: "Decisions and tasks",
  widgets: "Widgets",
  connections: "GitHub and Jira",
  updates: "Updates",
  done: "Done",
};

/** The global widget list with `id` shown or hidden; the order is kept, a missing widget is added at the end. */
export function withWidget(
  list: readonly WidgetSetting[],
  id: WidgetId,
  visible: boolean,
): WidgetSetting[] {
  return list.some((w) => w.id === id)
    ? list.map((w) => (w.id === id ? { ...w, visible } : w))
    : [...list, { id, visible }];
}

function WidgetsStep({
  services,
  save,
  onState,
}: {
  services: SettingsViewServices;
  save: ReturnType<typeof createAutosave>;
  onState: OnState;
}) {
  const list = useStore(services.store, (s) => s.settings?.workspace.widgets ?? DEFAULT_WIDGETS);
  const toggle = (id: WidgetId, shown: boolean) => {
    onState({ kind: "saving" }, "workspace.widgets");
    void save("workspace.widgets", withWidget(list, id, shown)).then((s) =>
      onState(s, "workspace.widgets"),
    );
  };
  return (
    <>
      <p className="guide__lead">
        The widgets new projects start with. Each project changes its own in its Workspace: + Add
        widget, and ⋯ › Remove from Workspace.
      </p>
      <ul className="guide__widgets" aria-label="Widgets">
        {list.map((w) => (
          <li key={w.id}>
            <label className="guide__widget">
              <input
                type="checkbox"
                checked={w.visible}
                onChange={(e) => toggle(w.id, e.currentTarget.checked)}
              />
              <span>
                <strong>{WIDGET_TITLES[w.id]}</strong>
                <span className="guide__about">{WIDGET_ABOUT[w.id]}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </>
  );
}

function ConnectionsStep({
  services,
  save,
  onState,
  jiraTokenSet,
}: {
  services: SettingsViewServices;
  save: ReturnType<typeof createAutosave>;
  onState: OnState;
  jiraTokenSet?: GuideServices["jiraTokenSet"];
}) {
  const jira = useStore(services.store, (s) => s.settings?.jira);
  const [token, setToken] = useState("");
  const [tokenNote, setTokenNote] = useState<{ error: boolean; text: string } | null>(null);
  const tokenId = useId();
  const put = (key: "jira.url" | "jira.email") => (v: string) => {
    onState({ kind: "saving" }, key);
    return save(key, v.trim() === "" ? null : v.trim()).then((s) => {
      onState(s, key);
      return s;
    });
  };
  const host = (() => {
    try {
      return jira?.url ? new URL(jira.url).host : null;
    } catch {
      return null;
    }
  })();
  const saveToken = () => {
    if (!jiraTokenSet || !host || token.trim() === "") return;
    jiraTokenSet(token.trim(), host).then(
      () => {
        setToken("");
        setTokenNote({ error: false, text: `Token saved for ${host}.` });
      },
      (e: unknown) => setTokenNote({ error: true, text: `Not saved: ${toIpcError(e).message}` }),
    );
  };
  return (
    <>
      <p className="guide__lead">
        Optional: both can wait. Without them the GitHub and Jira widgets say what they need.
      </p>
      <h4 className="guide__sub">GitHub</h4>
      <p>
        The GitHub widget uses the GitHub CLI. Sign in once in a terminal with{" "}
        <code>gh auth login</code>; Kodare uses that sign-in.
      </p>
      <h4 className="guide__sub">Jira</h4>
      <Field
        label="Site"
        hint="https://your-site.atlassian.net"
        at="jira.url"
        value={jira?.url ?? ""}
        onSave={put("jira.url")}
      />
      <Field label="E-mail" at="jira.email" value={jira?.email ?? ""} onSave={put("jira.email")} />
      {jiraTokenSet ? (
        <div className="settings__row">
          <label className="settings__label" htmlFor={tokenId}>
            API token
            <span className="settings__hint">
              {host
                ? "Kept in the system's credential store, never shown again"
                : "Enter the site first"}
            </span>
          </label>
          <span className="settings__control">
            <input
              id={tokenId}
              type="password"
              autoComplete="off"
              value={token}
              disabled={!host}
              onChange={(e) => setToken(e.currentTarget.value)}
            />
            <DialogButton disabled={!host || token.trim() === ""} onClick={saveToken}>
              Save token
            </DialogButton>
          </span>
        </div>
      ) : (
        <p className="settings__note">
          The API token is saved in Settings › Project › Widgets › Jira.
        </p>
      )}
      {tokenNote && (
        <p
          className={`settings__status${tokenNote.error ? " settings__status--error" : ""}`}
          role={tokenNote.error ? "alert" : "status"}
        >
          {visible(tokenNote.text)}
        </p>
      )}
    </>
  );
}

export function SetupGuide({
  services,
  onClose,
  onOpenFolder,
  start = "welcome",
}: {
  services: GuideServices;
  /** After the guide closed (it is recorded as seen first). */
  onClose(): void;
  /** "Open a folder…" on the last step; without it the step has Close only. */
  onOpenFolder?(): void;
  start?: GuideStep;
}) {
  const s = services.settings;
  const [step, setStep] = useState<GuideStep>(start);
  const [status, setStatus] = useState<SaveStatus | null>(null);
  const onState: OnState = useCallback((state, at) => setStatus({ state, at }), []);
  const save = useMemo(() => createAutosave(s), [s]);
  const titleId = useId();
  const index = GUIDE_STEPS.indexOf(step);
  const close = (then?: () => void) => {
    void services.done().catch(() => undefined);
    onClose();
    then?.();
  };
  const general = (part: GeneralPart) => (
    <GeneralSettings services={s} save={save} onState={onState} part={part} />
  );
  const body: Record<GuideStep, () => ReactNode> = {
    welcome: () => (
      <>
        <p className="guide__lead">
          Kodare is a workspace around Claude Code: a project Explorer, two terminals — Claude Code
          above, your own below — and the Documents panel.
        </p>
        <p>
          This guide sets what is the same for every project. Each choice is saved at once; skip any
          step, or the whole guide, and change everything later in Settings (Ctrl+,). You can run
          the guide again from Settings (Setup guide…) or the start screen.
        </p>
      </>
    ),
    claude: () => (
      <>
        <ClaudeSection services={s} />
        {general("claude")}
        {s.usage && <UsageSection usage={s.usage} />}
      </>
    ),
    appearance: () => general("appearance"),
    terminals: () => general("terminal"),
    aiWorkspace: () => general("decisions"),
    widgets: () => <WidgetsStep services={s} save={save} onState={onState} />,
    connections: () => (
      <ConnectionsStep
        services={s}
        save={save}
        onState={onState}
        jiraTokenSet={services.jiraTokenSet}
      />
    ),
    updates: () => general("updates"),
    done: () => (
      <>
        <p className="guide__lead">Kodare is set up.</p>
        <p>
          Open a folder to start working in it. Everything here is in Settings (Ctrl+,); each
          project arranges its own widgets in its Workspace.
        </p>
      </>
    ),
  };
  const last = step === "done";
  return (
    <Dialog role="dialog" labelId={titleId} onEscape={() => close()} className="guide">
      <SaveStatusContext.Provider value={status}>
        <header className="guide__header">
          <h2 id={titleId} className="guide__title">
            {TITLES[step]}
          </h2>
          <span
            className="guide__progress"
            aria-label={`Step ${index + 1} of ${GUIDE_STEPS.length}`}
          >
            {index + 1} / {GUIDE_STEPS.length}
          </span>
        </header>
        <ol className="guide__steps" aria-label="Steps">
          {GUIDE_STEPS.map((id, i) => (
            <li key={id} className={i === index ? "guide__dot guide__dot--now" : "guide__dot"}>
              <button
                type="button"
                aria-current={i === index ? "step" : undefined}
                title={TITLES[id]}
                aria-label={TITLES[id]}
                onClick={() => setStep(id)}
              />
            </li>
          ))}
        </ol>
        <div className="guide__body settings" data-guide-step={step}>
          {body[step]()}
        </div>
        <footer className="guide__footer">
          {!last && (
            <DialogButton className="guide__skip" onClick={() => close()}>
              Skip the guide
            </DialogButton>
          )}
          <span className="guide__spacer" />
          {index > 0 && (
            <DialogButton onClick={() => setStep(GUIDE_STEPS[index - 1]!)}>Back</DialogButton>
          )}
          {last ? (
            <>
              {onOpenFolder && (
                <DialogButton kind="accent" onClick={() => close(onOpenFolder)}>
                  Open a folder…
                </DialogButton>
              )}
              <DialogButton kind={onOpenFolder ? "neutral" : "accent"} onClick={() => close()}>
                Close
              </DialogButton>
            </>
          ) : (
            <DialogButton kind="accent" autoFocus onClick={() => setStep(GUIDE_STEPS[index + 1]!)}>
              {index === 0 ? "Set up" : "Next"}
            </DialogButton>
          )}
        </footer>
      </SaveStatusContext.Provider>
    </Dialog>
  );
}
