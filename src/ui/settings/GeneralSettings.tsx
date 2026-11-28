// Every setting Kodare may write, saved as it changes (source 14, F14-13): a checkbox at once, a field when it loses
// focus or on Enter. Each write goes through the preserving write against the file as last read (AC-M9-03), one at a
// time; a refusal (the file changed on disk, an invalid value) is said and the field shows the file's value again.
// Keys that run programs are shown, not edited (D-077).
import { useEffect, useState, type FocusEvent, type ReactNode } from "react";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type { EffectiveSettings, WritableSetting } from "../../ipc/types";
import type { SettingsViewServices } from "./SettingsView";
import { visible } from "../../widgets/git/visible";
import {
  DEFAULT_SHORTCUTS,
  keysOf,
  modifiersOf,
  SHORTCUT_IDS,
  SHORTCUT_NAMES,
  type ShortcutId,
} from "../shortcuts";

export type SaveState =
  { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "failed"; message: string };

/** Writes one key now, after any write still running; resolves to the outcome (never rejects). */
export function createAutosave(services: Pick<SettingsViewServices, "store" | "write">) {
  let queue: Promise<unknown> = Promise.resolve();
  return (key: WritableSetting, value: unknown): Promise<SaveState> => {
    const run = queue.then(async (): Promise<SaveState> => {
      try {
        await services.write([{ key, value }], services.store.getState().version);
        return { kind: "saved" };
      } catch (e) {
        const err = toIpcError(e);
        return {
          kind: "failed",
          message:
            err.kind === "Changed"
              ? `${err.message}. The view now shows the file as it is; change the value again.`
              : `Could not save ${key}: ${err.message}`,
        };
      }
    });
    queue = run;
    return run;
  };
}

type Save = ReturnType<typeof createAutosave>;

export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="settings__row">
      <span className="settings__label">
        {label}
        {hint && <span className="settings__hint">{hint}</span>}
      </span>
      <span className="settings__control">{children}</span>
    </div>
  );
}

export function Check({
  label,
  hint,
  value,
  onSave,
}: {
  label: string;
  hint?: string;
  value: boolean;
  onSave(v: boolean): void;
}) {
  return (
    <Row label={label} hint={hint}>
      <input
        type="checkbox"
        aria-label={label}
        checked={value}
        onChange={(e) => onSave(e.target.checked)}
      />
    </Row>
  );
}

/** A text or number field: edited freely, saved on blur / Enter when changed; Esc puts the file's value back. The
 * window losing focus (another window activated) is no blur of the field: the field keeps its focus and its draft, so
 * a half-typed value (an emptied field about to be retyped) is never saved by it. */
export function Field({
  label,
  hint,
  value,
  kind = "text",
  min,
  max,
  multiline = false,
  onSave,
}: {
  label: string;
  hint?: string;
  value: string;
  kind?: "text" | "number";
  min?: number;
  max?: number;
  multiline?: boolean;
  onSave(v: string): void;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const commit = () => {
    if (draft !== value) onSave(draft);
  };
  const common = {
    "aria-label": label,
    value: draft,
    onBlur: (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // The window lost focus: the field is still the focused element and gets focus back with the window.
      if (!document.hasFocus() && document.activeElement === e.currentTarget) return;
      commit();
    },
  };
  return (
    <Row label={label} hint={hint}>
      {multiline ? (
        <textarea
          {...common}
          rows={4}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => e.key === "Escape" && setDraft(value)}
        />
      ) : (
        <input
          {...common}
          type={kind}
          min={min}
          max={max}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") commit();
            if (e.key === "Escape") setDraft(value);
          }}
        />
      )}
    </Row>
  );
}

const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** A subgroup of the Settings view: a titled region inside a group. */
export function Sub({
  id,
  title,
  children,
}: {
  id: string;
  title: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="settings__sub" aria-labelledby={id}>
      <h4 id={id} className="settings__subtitle">
        {title}
      </h4>
      {children}
    </section>
  );
}

/** Which part of the global settings `GeneralSettings` renders (the view places each in its group). */
export type GeneralPart = "terminal" | "files" | "aiWorkspace" | "claude" | "agents";

export function GeneralSettings({
  services,
  save,
  onState,
  part,
}: {
  services: SettingsViewServices;
  save: Save;
  onState(s: SaveState): void;
  part: GeneralPart;
}) {
  const s: EffectiveSettings | null = useStore(services.store, (x) => x.settings);
  if (!s) return <p className="settings__note">…</p>;
  const put = (key: WritableSetting, value: unknown) => {
    onState({ kind: "saving" });
    void save(key, value).then(onState);
  };
  const num = (key: WritableSetting) => (v: string) => {
    const n = Number(v);
    if (v.trim() === "" || !Number.isFinite(n))
      onState({ kind: "failed", message: `${key} must be a number` });
    else put(key, n);
  };
  switch (part) {
    case "terminal":
      return (
        <Sub id="settings-terminal" title="Terminals">
          <Field
            label="Font size"
            kind="number"
            min={6}
            max={72}
            value={String(s.terminal.fontSize)}
            onSave={num("terminal.fontSize")}
          />
          <Field
            label="Scrollback lines"
            kind="number"
            min={0}
            max={1_000_000}
            value={String(s.terminal.scrollback)}
            onSave={num("terminal.scrollback")}
          />
          <Field
            label="Prompt"
            hint={
              "for new shells; empty: the shell's own; no $, ` or \\ (a prompt your shell configuration sets wins)"
            }
            value={s.terminal.prompt}
            onSave={(v) => put("terminal.prompt", v)}
          />
          <Row label="Shell" hint="settings.json by hand (it runs a program)">
            <code>{s.terminal.shell === null ? "login shell" : visible(s.terminal.shell)}</code>
          </Row>
        </Sub>
      );
    case "files":
      return (
        <Sub id="settings-files" title="Files">
          <Check
            label="Show excluded files"
            hint="dimmed in Files, and searched"
            value={s.explorer.showExcluded}
            onSave={(v) => put("explorer.showExcluded", v)}
          />
          <Field
            label="Excluded patterns"
            hint="one glob per line (global; a project's own add to them)"
            multiline
            value={s.explorer.exclude.join("\n")}
            onSave={(v) => put("explorer.exclude", lines(v))}
          />
          <Check
            label="Keep drafts of unsaved documents for crash recovery"
            hint={
              "unsaved text is kept in Kodare's private folder (~/.local/state/kodare/drafts) and offered after a " +
              "crash; deleted on save or discard; turning this off deletes all drafts"
            }
            value={s.documents?.keepDrafts ?? false}
            onSave={(v) => put("documents.keepDrafts", v)}
          />
        </Sub>
      );
    case "aiWorkspace":
      // The global default (REQ-AIW-02, F-M5-10): any value the settings reader takes (the backend checks it the
      // same way, `value_problem`); empty removes the key, so Kodare's default `workspace` applies.
      return (
        <Sub id="settings-ai-workspace-default" title="AI workspace">
          <Field
            label="Default folder"
            hint="for projects that name none: relative to each project (workspace, docs/ai) or outside it (../ai, ~/ai, an absolute path); empty: workspace"
            value={s.aiWorkspace.defaultDirectory}
            onSave={(v) => put("aiWorkspace.defaultDirectory", v.trim() === "" ? null : v.trim())}
          />
        </Sub>
      );
    case "claude":
      return (
        <Sub id="settings-claude-general" title="Start">
          <Check
            label="Start Claude Code in the upper terminal"
            value={s.claude.autoStart}
            onSave={(v) => put("claude.autoStart", v)}
          />
          <Check
            label="Continue from the worklog when it starts"
            value={s.claude.resumeFromWorklog}
            onSave={(v) => put("claude.resumeFromWorklog", v)}
          />
          <Row
            label="Program, automatic installation"
            hint="settings.json by hand (they run programs)"
          >
            <code>
              {s.claude.path === null ? "found on PATH" : visible(s.claude.path)} · install{" "}
              {s.claude.autoInstall ? "on" : "off"}
            </code>
          </Row>
        </Sub>
      );
    case "agents":
      return (
        <>
          <Field
            label="Agents refresh (seconds)"
            hint="while Kodare is focused; 5–3600"
            kind="number"
            min={5}
            max={3600}
            value={String(s.claude.pollSeconds)}
            onSave={num("claude.pollSeconds")}
          />
          <Field
            label="Agents refresh, unfocused (seconds)"
            kind="number"
            min={5}
            max={3600}
            value={String(s.claude.pollUnfocusedSeconds)}
            onSave={num("claude.pollUnfocusedSeconds")}
          />
        </>
      );
  }
}

/**
 * The keyboard shortcuts (D-108): one row per action with its keys; the field records the next key press (the
 * App's shortcuts are not run while it has the focus), Esc leaves it as it was, Backspace turns the shortcut off,
 * Reset puts the default back. A key used by two actions is said.
 */
export function ShortcutSettings({
  services,
  save,
  onState,
}: {
  services: SettingsViewServices;
  save: Save;
  onState(s: SaveState): void;
}) {
  const overrides = useStore(services.store, (x) => x.settings?.keyboard?.shortcuts) ?? {};
  const bindings = { ...DEFAULT_SHORTCUTS, ...pickShortcuts(overrides) };
  const write = (next: Record<string, string>) => {
    onState({ kind: "saving" });
    void save("keyboard.shortcuts", next).then(onState);
  };
  const set = (id: ShortcutId, keys: string | null) => {
    const next = { ...overrides };
    if (keys === null || keys === DEFAULT_SHORTCUTS[id]) delete next[id];
    else next[id] = keys;
    write(next);
  };
  const used = new Map<string, ShortcutId[]>();
  for (const id of SHORTCUT_IDS) {
    const label = id === "selectProject" ? `${bindings[id]}+digit` : bindings[id];
    if (bindings[id] !== "") used.set(label, [...(used.get(label) ?? []), id]);
  }
  return (
    <Sub id="settings-shortcuts" title="Keyboard shortcuts">
      {SHORTCUT_IDS.map((id) => {
        const label = id === "selectProject" ? `${bindings[id]}+digit` : bindings[id];
        const clash = (used.get(label) ?? []).filter((other) => other !== id);
        return (
          <Row
            key={id}
            label={SHORTCUT_NAMES[id]}
            hint={
              clash.length > 0
                ? `also used for: ${clash.map((c) => SHORTCUT_NAMES[c]).join(", ")}`
                : undefined
            }
          >
            <span className="settings__keys-box">
              <input
                className={`settings__keys${clash.length > 0 ? " settings__keys--clash" : ""}`}
                aria-label={`Keys: ${SHORTCUT_NAMES[id]}`}
                data-shortcut-capture=""
                type="text"
                readOnly
                placeholder="off"
                value={
                  id === "selectProject" && bindings[id] !== ""
                    ? `${bindings[id]}+1…9`
                    : bindings[id]
                }
                title="Press the new keys here; Backspace turns it off, Esc keeps it"
                onKeyDown={(e) => {
                  if (e.key === "Tab") return;
                  e.preventDefault();
                  e.stopPropagation();
                  if (e.key === "Escape") return e.currentTarget.blur();
                  if (e.key === "Backspace" && !e.ctrlKey && !e.altKey && !e.metaKey)
                    return set(id, "");
                  const keys =
                    id === "selectProject"
                      ? /^[1-9]$/.test(e.key)
                        ? modifiersOf(e)
                        : null
                      : keysOf(e);
                  if (keys !== null && keys !== bindings[id]) set(id, keys);
                }}
              />
              {bindings[id] !== DEFAULT_SHORTCUTS[id] && (
                <button
                  type="button"
                  className="settings__keys-reset"
                  aria-label={`Reset: ${SHORTCUT_NAMES[id]}`}
                  title={`Back to the default (${DEFAULT_SHORTCUTS[id] || "off"})`}
                  onClick={() => set(id, null)}
                >
                  ×
                </button>
              )}
            </span>
          </Row>
        );
      })}
    </Sub>
  );
}

/** The overrides that name a shortcut. */
function pickShortcuts(
  overrides: Readonly<Record<string, string>>,
): Partial<Record<ShortcutId, string>> {
  const out: Partial<Record<ShortcutId, string>> = {};
  for (const id of SHORTCUT_IDS) if (typeof overrides[id] === "string") out[id] = overrides[id];
  return out;
}
