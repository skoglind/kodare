import { useState, type ReactNode } from "react";
import { useStore } from "zustand";
import { Button } from "../common/Button";
import { Dropdown } from "../common/Dropdown";
import { ChoiceRow } from "../common/ChoiceRow";
import type {
  DarkPalette,
  EffectiveSettings,
  KeepDays,
  NotifyWaiting,
  LightPalette,
  ThemePreference,
  WritableSetting,
} from "../../ipc/types";
import type { SettingsViewServices } from "./services";
import {
  Check,
  KeepDrafts,
  Row,
  RowInput,
  Sub,
  withState,
  type OnState,
  type SaveState,
  type Save,
} from "./fields";
import { useAgent } from "../../state/agents";
import {
  DEFAULT_SHORTCUTS,
  displayKeys,
  keysOf,
  modifiersOf,
  shortcutProblem,
  SHORTCUT_IDS,
  shortcutName,
  shortcutLabel,
  SUGGESTED_SHORTCUTS,
  bindingsWith,
  TERMINAL_KEEPS,
  type ShortcutAction,
  type ShortcutId,
} from "../../state/shortcuts";
import { Loading } from "../common/loadStates";

/** In the Global tab's order; "rendering" is in its Advanced group. */
export type GeneralPart = "appearance" | "documents" | "agent" | "rendering";

const THEME_CHOICES: readonly { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

const DARK_CHOICES: readonly { value: DarkPalette; label: string }[] = [
  { value: "dark", label: "Standard" },
  { value: "soft", label: "Softer" },
  { value: "black", label: "Black" },
];
const LIGHT_CHOICES: readonly { value: LightPalette; label: string }[] = [
  { value: "light", label: "Standard" },
  { value: "warm", label: "Warm" },
];
const ACCENT_CHOICES = (
  [
    ["blue", "Blue"],
    ["green", "Green"],
    ["violet", "Violet"],
    ["orange", "Orange"],
    ["pink", "Pink"],
    ["grey", "Grey"],
  ] as const
).map(([value, label]) => ({ value, label, swatch: `--accent-${value}` as const }));

const NOTIFY_CHOICES: readonly { value: NotifyWaiting; label: string }[] = [
  { value: "questions", label: "When it asks something" },
  { value: "all", label: "Also when it has finished" },
  { value: "off", label: "Never" },
];

const KEEP_DAYS_CHOICES: readonly { value: string; label: string }[] = [
  { value: "7", label: "After 7 days" },
  { value: "30", label: "After 30 days" },
  { value: "90", label: "After 90 days" },
  { value: "365", label: "After a year" },
  { value: "off", label: "Never" },
];

/** With the number of days set by hand in the file. */
const keepDaysChoices = (now: KeepDays) =>
  KEEP_DAYS_CHOICES.some((c) => c.value === String(now))
    ? KEEP_DAYS_CHOICES
    : [{ value: String(now), label: `After ${now} days` }, ...KEEP_DAYS_CHOICES];

/**
 * WebKit reads it once, when Kodare starts, so a change applies at the next start. Nothing turns it
 * on by itself.
 */
function RenderingSettings({
  value,
  put,
}: {
  value: boolean;
  put(key: WritableSetting, value: unknown): Promise<SaveState>;
}) {
  return (
    <Sub id="settings-rendering" title="Rendering">
      <SafeRendering value={value} put={put} />
    </Sub>
  );
}

/** Without a subgroup of its own. */
function SafeRendering({
  value,
  put,
}: {
  value: boolean;
  put(key: WritableSetting, value: unknown): Promise<SaveState>;
}) {
  // The value this view was opened with: the one most likely in force.
  const [opened] = useState(value);
  return (
    <>
      <Check
        label="Safe rendering"
        hint="For a blank or garbled window"
        at="rendering.safe"
        value={value}
        onSave={(v) => void put("rendering.safe", v)}
      />
      {value !== opened && (
        <p className="settings__note" role="status">
          Restart Kodare to apply it.
        </p>
      )}
    </>
  );
}

export function GeneralSettings({
  services,
  save,
  onState,
  part,
  first,
  extra,
}: {
  services: SettingsViewServices;
  save: Save;
  onState: OnState;
  part: GeneralPart;
  /** Shown at the start of the agent's subgroup. */
  first?: ReactNode;
  /** Shown at the end of it. */
  extra?: ReactNode;
}) {
  const s: EffectiveSettings | null = useStore(services.store, (x) => x.settings);
  // Not read yet: what is shown with the part (Claude usage) needs no settings.
  if (!s)
    return (
      <>
        <Loading className="settings__note" />
        {extra}
      </>
    );
  const put = (key: WritableSetting, value: unknown): Promise<SaveState> =>
    withState(onState, key, () => save(key, value));
  switch (part) {
    case "appearance":
      // The backend switches every window (and follows the desktop for "system").
      return (
        <Sub id="settings-appearance" title="Appearance">
          <Row label="Theme" at="appearance.theme">
            <Dropdown
              label="Theme"
              value={s.appearance?.theme ?? "system"}
              options={THEME_CHOICES}
              onChange={(theme) => void put("appearance.theme", theme)}
            />
          </Row>
          <Row label="Dark colours" at="appearance.darkPalette">
            <Dropdown
              label="Dark colours"
              value={s.appearance?.darkPalette ?? "dark"}
              options={DARK_CHOICES}
              onChange={(palette) => void put("appearance.darkPalette", palette)}
            />
          </Row>
          <Row label="Light colours" at="appearance.lightPalette">
            <Dropdown
              label="Light colours"
              value={s.appearance?.lightPalette ?? "light"}
              options={LIGHT_CHOICES}
              onChange={(palette) => void put("appearance.lightPalette", palette)}
            />
          </Row>
          <Row label="Accent colour" at="appearance.accent">
            <ChoiceRow
              label="Accent colour"
              value={s.appearance?.accent ?? "blue"}
              options={ACCENT_CHOICES}
              choose={(accent) => void put("appearance.accent", accent)}
            />
          </Row>
        </Sub>
      );
    case "documents":
      return (
        <Sub id="settings-documents" title="Editor and documents">
          <KeepDrafts
            value={s.documents?.keepDrafts ?? false}
            onSave={(v) =>
              void put("documents.keepDrafts", v).then((state) => {
                if (!v && state.kind === "saved") void services.clearDrafts?.();
              })
            }
          />
        </Sub>
      );
    case "agent":
      // For every agent, as far as Kodare can do it with it. `claude.autoInstall` runs an installer and is changed by hand.
      return (
        <Sub id="settings-agent" title="Agent">
          {first}
          <Check
            label="Read worklog at start"
            at="claude.resumeFromWorklog"
            value={s.claude.resumeFromWorklog}
            onSave={(v) => void put("claude.resumeFromWorklog", v)}
          />
          <Row label="Desktop notification" at="claude.notifyWaiting">
            <Dropdown
              label="Desktop notification"
              value={s.claude.notifyWaiting}
              options={NOTIFY_CHOICES}
              onChange={(v) => void put("claude.notifyWaiting", v)}
            />
          </Row>
          <Check
            label="News from Anthropic"
            hint="In the Claude widget; asks code.claude.com and claude.com up to four times a day"
            at="claude.news"
            value={s.claude.news}
            onSave={(v) => void put("claude.news", v)}
          />
          <Row label="Remove old pictures" at="pictures.keepDays">
            <Dropdown
              label="Remove old pictures"
              value={String(s.pictures?.keepDays ?? "off")}
              options={keepDaysChoices(s.pictures?.keepDays ?? "off")}
              onChange={(v) => void put("pictures.keepDays", v === "off" ? "off" : Number(v))}
            />
          </Row>
          {extra}
        </Sub>
      );
    case "rendering":
      return <RenderingSettings value={s.rendering?.safe ?? false} put={put} />;
  }
}

/**
 * The field records the next key press (the App's shortcuts are not run while it has the focus);
 * Esc leaves it as it was, Backspace turns the shortcut off. A key without Ctrl, Alt or Meta (other
 * than F1–F24) is not taken: it would be taken from every terminal and text field.
 */
export function ShortcutSettings({
  services,
  save,
  onState,
}: {
  services: SettingsViewServices;
  save: Save;
  onState: OnState;
}) {
  const overrides = useStore(services.store, (x) => x.settings?.keyboard?.shortcuts) ?? {};
  const agent = useAgent(null).name;
  const nameOf = (id: ShortcutId) => shortcutName(id, agent);
  const [all, setAll] = useState(false);
  const bindings = bindingsWith(overrides);
  const set = (id: ShortcutId, keys: string | null) => {
    const changed = (now: EffectiveSettings | null) => {
      const next = { ...now?.keyboard?.shortcuts };
      delete next[id];
      if (keys !== null && keys !== bindingsWith(next)[id]) next[id] = keys;
      return next;
    };
    void withState(onState, shortcutAt(id), () => save("keyboard.shortcuts", changed));
  };
  const used = new Map<string, ShortcutId[]>();
  for (const id of SHORTCUT_IDS) {
    const label = id === "selectProject" ? `${bindings[id]}+digit` : bindings[id];
    if (bindings[id] !== "") used.set(label, [...(used.get(label) ?? []), id]);
  }
  const clashOf = (id: ShortcutId) => {
    const label = id === "selectProject" ? `${bindings[id]}+digit` : bindings[id];
    return (used.get(label) ?? []).filter((other) => other !== id);
  };
  // Off with suggested keys: offered with one click, unless taken.
  const suggestedOf = (id: ShortcutId) =>
    bindings[id] === "" ? SUGGESTED_SHORTCUTS[id] : undefined;
  const shown = all
    ? SHORTCUT_IDS
    : SHORTCUT_IDS.filter(
        (id) =>
          bindings[id] !== DEFAULT_SHORTCUTS[id] ||
          suggestedOf(id) !== undefined ||
          clashOf(id).length > 0,
      );
  return (
    <Sub id="settings-shortcuts" title="Keyboard shortcuts">
      {shown.map((id) => {
        const clash = clashOf(id);
        const suggested = suggestedOf(id);
        const suggestedFree = suggested !== undefined && !used.has(suggested);
        return (
          <Row
            key={id}
            label={nameOf(id)}
            hint={
              clash.length > 0
                ? `Also used for: ${clash.map((c) => nameOf(c)).join(", ")}`
                : TERMINAL_KEEPS.has(id as ShortcutAction)
                  ? "Not in a terminal"
                  : undefined
            }
            at={shortcutAt(id)}
          >
            <span className="settings__keys-box">
              <RowInput
                className={`settings__keys${clash.length > 0 ? " settings__keys--clash" : ""}`}
                aria-label={`Keys: ${nameOf(id)}`}
                data-shortcut-capture=""
                type="text"
                readOnly
                placeholder="off"
                value={shortcutLabel(id, bindings)}
                title="Press the new keys; Backspace turns it off"
                onKeyDown={(e) => {
                  if (e.key === "Tab") return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key === "Escape") return;
                  if (e.key === "Backspace" && !e.ctrlKey && !e.altKey && !e.metaKey)
                    return set(id, "");
                  const keys =
                    id === "selectProject"
                      ? /^[1-9]$/.test(e.key)
                        ? modifiersOf(e)
                        : null
                      : keysOf(e);
                  if (keys === null || keys === bindings[id]) return;
                  const problem = id === "selectProject" ? null : shortcutProblem(keys);
                  if (problem !== null)
                    return onState(
                      { kind: "failed", message: `Not taken: ${displayKeys(keys)} ${problem}` },
                      shortcutAt(id),
                    );
                  set(id, keys);
                }}
              />
              {bindings[id] !== DEFAULT_SHORTCUTS[id] && overrides[id] !== undefined && (
                <Button
                  kind="icon"
                  className="settings__keys-reset"
                  aria-label={`Reset: ${nameOf(id)}`}
                  title={`Reset to ${displayKeys(DEFAULT_SHORTCUTS[id], undefined, id === "selectProject") || "off"}`}
                  onClick={() => set(id, null)}
                >
                  ×
                </Button>
              )}
              {suggested !== undefined && suggestedFree && (
                <Button
                  className="settings__keys-suggest"
                  aria-label={`Use ${displayKeys(suggested)}: ${nameOf(id)}`}
                  onClick={() => set(id, suggested)}
                >
                  Use {displayKeys(suggested)}
                </Button>
              )}
            </span>
          </Row>
        );
      })}
      <div className="settings__actions">
        <Button aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show all (${SHORTCUT_IDS.length})`}
        </Button>
      </div>
    </Sub>
  );
}

const shortcutAt = (id: ShortcutId) => `keyboard.shortcuts.${id}`;
