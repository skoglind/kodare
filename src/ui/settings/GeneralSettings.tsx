// Every setting Kodare may write, saved as it changes (source 14, F14-13): a checkbox at once, a field when it loses
// focus or on Enter. Each write goes through the preserving write against the file as last read (AC-M9-03), one at a
// time; a refusal (the file changed on disk, an invalid value) is said next to the control that changed, and the field
// shows the file's value again (SET-03). Keys that run programs are changed by hand, not here (D-077).
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
} from "react";
import { SuccessToast } from "./statusNote";
import { setFieldDraft, type SettingsTab } from "./fieldDrafts";
import { DialogButton } from "../common/DialogCard";
import { useStore } from "zustand";
import { toIpcError } from "../../ipc/errors";
import type {
  CursorStyle,
  EffectiveSettings,
  TextMode,
  ThemePreference,
  WritableSetting,
} from "../../ipc/types";
import { ZOOM_DEFAULT, ZOOM_STEPS } from "../appearance";
import type { SettingsViewServices } from "./SettingsView";
import {
  DEFAULT_SHORTCUTS,
  DOCUMENT_ACTIONS,
  keysOf,
  modifiersOf,
  shortcutProblem,
  SHORTCUT_IDS,
  SHORTCUT_NAMES,
  shortcutLabel,
  SUGGESTED_SHORTCUTS,
  TERMINAL_KEEPS,
  type ShortcutAction,
  type ShortcutId,
} from "../shortcuts";

export type SaveState =
  { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "failed"; message: string };

/** The text of a refused write (SET-03, SET-11): said next to the control, so it names no key. */
export function failedMessage(e: unknown): string {
  const err = toIpcError(e);
  return err.kind === "Changed"
    ? `${err.message}. The view now shows the file as it is; change the value again.`
    : `Not saved: ${err.message}`;
}

/** Writes one key now, after any write still running; resolves to the outcome (never rejects). */
export function createAutosave(services: Pick<SettingsViewServices, "store" | "write">) {
  let queue: Promise<unknown> = Promise.resolve();
  return (key: WritableSetting, value: unknown): Promise<SaveState> => {
    const run = queue.then(async (): Promise<SaveState> => {
      try {
        await services.write([{ key, value }], services.store.getState().version);
        return { kind: "saved" };
      } catch (e) {
        return { kind: "failed", message: failedMessage(e) };
      }
    });
    queue = run;
    return run;
  };
}

type Save = ReturnType<typeof createAutosave>;

/**
 * The last save's outcome and the control it belongs to (SET-03): said next to that control (`at`, usually the key),
 * not at the top of a long scrolling view. One at a time: a new change replaces it.
 */
export interface SaveStatus {
  at: string;
  state: SaveState;
}

export const SaveStatusContext = createContext<SaveStatus | null>(null);

/** Reports a save's progress or outcome for the control `at`. */
export type OnState = (state: SaveState, at: string) => void;

/** The outcome of the last save when it belongs to `at` ("Saving…", "Saved.", or why not, as an alert). "Saved." is
 * the green toast where the app shows one (TASK-000085), not text beside the control. */
export function SaveNote({ at }: { at: string }) {
  const status = useContext(SaveStatusContext);
  const toast = useContext(SuccessToast);
  const saved = status?.at === at && status.state.kind === "saved" ? status : null;
  useEffect(() => {
    if (saved && toast) toast("Saved.");
  }, [saved, toast]);
  if (!status || status.at !== at || status.state.kind === "idle") return null;
  if (saved && toast) return null;
  const s = status.state;
  return (
    <span
      className={`settings__status settings__row-status${s.kind === "failed" ? " settings__status--error" : ""}`}
      role={s.kind === "failed" ? "alert" : "status"}
    >
      {s.kind === "saving" ? "Saving…" : s.kind === "saved" ? "Saved." : s.message}
    </span>
  );
}

/**
 * The "?" beside a label (TASK-000089): the longer explanation of a setting, as a tooltip on hover and, clicked, as
 * text below the hint — so the row itself says only what one needs to choose.
 */
export function MoreButton({
  about,
  open,
  controls,
  tip,
  onToggle,
}: {
  about: string;
  open: boolean;
  controls: string;
  tip?: string;
  onToggle(): void;
}) {
  return (
    <button
      type="button"
      className="settings__more"
      aria-label={`More about ${about}`}
      aria-expanded={open}
      aria-controls={controls}
      title={tip}
      onClick={onToggle}
    >
      ?
    </button>
  );
}

/** A label's "?" and the text it shows: [button, text]; both null without `more`. */
export function useMore(about: string, more: ReactNode | undefined): [ReactNode, ReactNode] {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (more === undefined || more === null || more === "") return [null, null];
  return [
    <MoreButton
      key="more"
      about={about}
      open={open}
      controls={id}
      tip={typeof more === "string" ? more : undefined}
      onToggle={() => setOpen((o) => !o)}
    />,
    <span key="more-text" id={id} className="settings__more-text" hidden={!open}>
      {more}
    </span>,
  ];
}

/** A short note in a section, with its longer explanation behind a "?" (TASK-000089). */
export function Note({
  about,
  more,
  children,
}: {
  /** What the "?" is about, for its name ("More about …"). */
  about: string;
  more: ReactNode;
  children: ReactNode;
}) {
  const [button, text] = useMore(about, more);
  return (
    <div className="settings__note settings__note--more">
      {children}
      {button}
      {text}
    </div>
  );
}

export function Row({
  label,
  hint,
  more,
  at,
  live = false,
  children,
}: {
  label: string;
  /** A few words below the label: what one needs to know to choose. */
  hint?: string;
  /** The longer explanation, behind the label's "?" (a tooltip, or text below the hint when clicked). */
  more?: ReactNode;
  /** Where a save's outcome for this row is said (SET-03): the key it writes. */
  at?: string;
  /** The hint is a state that changes (role status). */
  live?: boolean;
  children: ReactNode;
}) {
  const [button, text] = useMore(label, more);
  return (
    <div className="settings__row">
      <span className="settings__label">
        <span className="settings__label-line">
          {label}
          {button}
        </span>
        {hint && (
          <span className="settings__hint" role={live ? "status" : undefined}>
            {hint}
          </span>
        )}
        {text}
      </span>
      <span className="settings__control">{children}</span>
      {at !== undefined && <SaveNote at={at} />}
    </div>
  );
}

export function Check({
  label,
  hint,
  more,
  at,
  value,
  onSave,
}: {
  label: string;
  hint?: string;
  more?: ReactNode;
  at?: string;
  value: boolean;
  onSave(v: boolean): void;
}) {
  return (
    <Row label={label} hint={hint} more={more} at={at}>
      <input
        type="checkbox"
        aria-label={label}
        checked={value}
        onChange={(e) => onSave(e.target.checked)}
      />
    </Row>
  );
}

/**
 * `documents.keepDrafts`: turning it off deletes every project's drafts — the last copy of unsaved text after a crash
 * — so it asks first, with Cancel focused (T-INV-03, DOC-27). Turning it on saves at once.
 */
export function KeepDrafts({ value, onSave }: { value: boolean; onSave(v: boolean): void }) {
  const [asking, setAsking] = useState(false);
  const label = "Keep drafts of unsaved documents for crash recovery";
  return (
    <>
      <Check
        label={label}
        hint="Offered again after a crash"
        more={
          "Unsaved text is kept in Kodare's private folder (~/.local/state/kodare/drafts) and deleted on save or " +
          "discard. Turning this off deletes all drafts."
        }
        at="documents.keepDrafts"
        value={value && !asking}
        onSave={(v) => {
          if (v) onSave(true);
          setAsking(!v);
        }}
      />
      {asking && (
        <Row label="" hint="">
          <span className="settings__ask" role="group" aria-label="Turn off drafts">
            Turning this off deletes the kept drafts of every project, also of closed ones; their
            text cannot be restored.{" "}
            <DialogButton
              kind="danger"
              onClick={() => {
                setAsking(false);
                onSave(false);
              }}
            >
              Turn off and delete drafts
            </DialogButton>{" "}
            <DialogButton autoFocus onClick={() => setAsking(false)}>
              Cancel
            </DialogButton>
          </span>
        </Row>
      )}
    </>
  );
}

/** A text or number field: edited freely, saved on blur / Enter when changed; Esc puts the file's value back. The
 * window losing focus (another window activated) is no blur of the field: the field keeps its focus and its draft, so
 * a half-typed value (an emptied field about to be retyped) is never saved by it. A refused value is not left in the
 * field: when `onSave` resolves to a failure, the field shows the file's value again (SET-03) — unless it was edited
 * meanwhile. */
export function Field({
  label,
  hint,
  more,
  at,
  value,
  kind = "text",
  min,
  max,
  multiline = false,
  onSave,
}: {
  label: string;
  hint?: string;
  more?: ReactNode;
  at?: string;
  value: string;
  kind?: "text" | "number";
  min?: number;
  max?: number;
  multiline?: boolean;
  onSave(v: string): void | Promise<SaveState>;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  /** Saves `text`; a refusal puts the stored value back if the field still shows `text`. */
  const saveText = (text: string, save: (v: string) => void | Promise<SaveState>) => {
    void save(text)?.then((s) => {
      if (s.kind === "failed") setDraft((d) => (d === text ? latest.current.value : d));
    });
  };
  const commit = () => {
    if (draft !== value) saveText(draft, onSave);
  };
  // A changed value not saved yet is known to the close question (T-INV-05): Save all saves it, Show focuses it.
  const key = useId();
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const latest = useRef({ draft, value, onSave });
  latest.current = { draft, value, onSave };
  useEffect(() => {
    const el = field.current;
    const projectId = el?.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    const tab = el?.closest<HTMLElement>("[data-settings-tab]")?.dataset.settingsTab as
      SettingsTab | undefined;
    if (draft === value || !projectId) {
      setFieldDraft(key, null);
      return;
    }
    setFieldDraft(key, {
      projectId,
      tab: tab ?? "global",
      label,
      commit: () => {
        const { draft: d, value: v, onSave: save } = latest.current;
        if (d !== v) saveText(d, save);
      },
      focus: () => field.current?.focus(),
    });
  }, [key, draft, value, label]);
  useEffect(() => () => setFieldDraft(key, null), [key]);
  const common = {
    ref: field,
    "aria-label": label,
    value: draft,
    onBlur: (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // The window lost focus: the field is still the focused element and gets focus back with the window.
      if (!document.hasFocus() && document.activeElement === e.currentTarget) return;
      commit();
    },
  };
  return (
    <Row label={label} hint={hint} more={more} at={at}>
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

/** The non-empty, trimmed lines of a multi-line field (one exclude pattern per line). */
export const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/** A subgroup of the Settings view: a titled region inside a group; `more` is its longer explanation, behind the
 * title's "?" (TASK-000089). */
export function Sub({
  id,
  title,
  more,
  children,
}: {
  id: string;
  title: ReactNode;
  more?: ReactNode;
  children: ReactNode;
}) {
  const [button, text] = useMore(typeof title === "string" ? title : "this section", more);
  return (
    <section className="settings__sub" aria-labelledby={id}>
      <div className="settings__sub-head">
        <h4 id={id} className="settings__subtitle">
          {title}
        </h4>
        {button}
      </div>
      {text}
      {children}
    </section>
  );
}

/** Which part of the global settings `GeneralSettings` renders (the view places each in its group). "system" is
 * "updates" and "rendering" in one subgroup (DEC-000040 `system_group`), as the view shows them. */
export type GeneralPart =
  | "appearance"
  | "terminal"
  | "explorer"
  | "documents"
  | "aiWorkspace"
  | "updates"
  | "rendering"
  | "system"
  | "claude"
  | "agents";

/** `appearance.theme` (T-THEME-c, D-198): the choices in the Theme select. */
export const THEME_CHOICES: readonly { value: ThemePreference; label: string }[] = [
  { value: "system", label: "Same as the system" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

/** `terminal.cursorStyle` (T-INV-73): the choices in the Cursor select. */
export const CURSOR_CHOICES: readonly { value: CursorStyle; label: string }[] = [
  { value: "block", label: "Block" },
  { value: "bar", label: "Bar" },
  { value: "underline", label: "Underline" },
];

/** The Zoom select's choices (T-INV-73): the keys' steps, and a value set by hand among them. */
export function zoomChoices(current: number): number[] {
  return ZOOM_STEPS.includes(current)
    ? [...ZOOM_STEPS]
    : [...ZOOM_STEPS, current].sort((a, b) => a - b);
}

/** The zoom keys in force, for the Zoom row's hint ("" when all are off). */
const zoomKeys = () =>
  (["zoomIn", "zoomOut", "zoomReset"] as const)
    .map((id) => shortcutLabel(id))
    .filter((k) => k !== "")
    .join(" / ");

/**
 * `rendering.safe` (T-INV-72, STAB-11, D-279): WebKit reads it once, when Kodare starts, so a change says that it
 * applies at the next start. Nothing turns it on by itself (D-199).
 */
export function RenderingSettings({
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

/** `rendering.safe`'s row and its "start again" note, without a subgroup of its own (Settings › System). */
export function SafeRendering({
  value,
  put,
}: {
  value: boolean;
  put(key: WritableSetting, value: unknown): Promise<SaveState>;
}) {
  // The value this view was opened with: the one most likely in force (a change made here applies at the next start).
  const [opened] = useState(value);
  return (
    <>
      <Check
        label="Safe rendering"
        hint="For a blank, black or garbled window; a little slower"
        more={
          "For some graphics drivers: WebKit hands pages over in shared memory instead of GPU buffers " +
          "(WEBKIT_DISABLE_DMABUF_RENDERER=1). Takes effect when Kodare starts again; kodare --safe-rendering " +
          "does the same for one start."
        }
        at="rendering.safe"
        value={value}
        onSave={(v) => void put("rendering.safe", v)}
      />
      {value !== opened && (
        <p className="settings__note" role="status">
          Quit Kodare and start it again to{" "}
          {value ? "turn safe rendering on" : "turn safe rendering off"}.
        </p>
      )}
    </>
  );
}

/** The "?" of a font field ({font}: an example). */
const FONT_MORE = "Font names as in CSS, for example {font}.";

export function GeneralSettings({
  services,
  save,
  onState,
  part,
}: {
  services: SettingsViewServices;
  save: Save;
  onState: OnState;
  part: GeneralPart;
}) {
  const s: EffectiveSettings | null = useStore(services.store, (x) => x.settings);
  if (!s) return <p className="settings__note">…</p>;
  /** Saves `key`; the outcome is said next to its control (SET-03). */
  const put = (key: WritableSetting, value: unknown): Promise<SaveState> => {
    onState({ kind: "saving" }, key);
    return save(key, value).then((state) => {
      onState(state, key);
      return state;
    });
  };
  const num =
    (key: WritableSetting) =>
    (v: string): Promise<SaveState> => {
      const n = Number(v);
      if (v.trim() !== "" && Number.isFinite(n)) return put(key, n);
      const state: SaveState = { kind: "failed", message: "Not saved: must be a number" };
      onState(state, key);
      return Promise.resolve(state);
    };
  /** A font family: empty removes the key (Kodare's monospace font). */
  const fontFamily = (key: WritableSetting) => (v: string) =>
    put(key, v.trim() === "" ? null : v.trim());
  const zoom = s.appearance?.zoom ?? ZOOM_DEFAULT;
  // T-INV-27 (DEC-000016 `update_notice`): opt-in; About › Check for updates asks once whatever this says.
  const updates = (
    <Check
      label="Check for a new version once a day"
      hint="A notice when a newer release exists"
      more={
        "One request to kodare.app/latest.json, with nothing about you or this computer. About › Check for " +
        "updates asks once, also while this is off."
      }
      at="updates.check"
      value={s.updates?.check ?? false}
      onSave={(v) => void put("updates.check", v)}
    />
  );
  switch (part) {
    case "appearance":
      // T-THEME-c: saved at once; the backend switches every window (and follows the desktop for "system").
      return (
        <Sub id="settings-appearance" title="Appearance">
          <Row
            label="Theme"
            more="Same as the system follows the desktop's light or dark style (light when it states no preference, dark when Kodare cannot ask the desktop)."
            at="appearance.theme"
          >
            <select
              aria-label="Theme"
              value={s.appearance?.theme ?? "system"}
              onChange={(e) => void put("appearance.theme", e.target.value as ThemePreference)}
            >
              {THEME_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Row>
          {/* T-THEME-d (DEC-000017 `claude_theme`): Kodare changes Claude Code's own theme setting on a switch. */}
          <Check
            label="Claude Code follows the theme"
            hint="Its theme switches to dark or light with Kodare's"
            more="Only while Claude Code's theme is plain dark or light: a colour-blind, ANSI, auto or custom theme is kept."
            at="claude.followTheme"
            value={s.claude.followTheme}
            onSave={(v) => void put("claude.followTheme", v)}
          />
          {/* T-INV-73 (UX-15, D-198): every window's zoom; the backend applies it at once. */}
          <Row
            label="Zoom"
            hint="Every Kodare window"
            more={zoomKeys() === "" ? undefined : `Keys: ${zoomKeys()}.`}
            at="appearance.zoom"
          >
            <select
              aria-label="Zoom"
              value={String(zoom)}
              onChange={(e) => void put("appearance.zoom", Number(e.target.value))}
            >
              {zoomChoices(zoom).map((z) => (
                <option key={z} value={String(z)}>
                  {z} %
                </option>
              ))}
            </select>
          </Row>
        </Sub>
      );
    case "terminal":
      // DEC-000040: terminal.prompt (a shell's own prompt mostly wins) and terminal.shell (runs a program, D-077) are
      // not rows here; both stay keys of settings.json, changed by hand.
      return (
        <Sub id="settings-terminal" title="Terminals">
          <Field
            label="Font size"
            kind="number"
            min={6}
            max={72}
            at="terminal.fontSize"
            value={String(s.terminal.fontSize)}
            onSave={num("terminal.fontSize")}
          />
          {/* T-INV-73 (SET-08, D-198): font and cursor, applied to running terminals at once. */}
          <Field
            label="Font"
            hint="Empty: the system's monospace font"
            more={FONT_MORE.replace("{font}", '"Fira Code", monospace')}
            at="terminal.fontFamily"
            value={s.terminal.fontFamily ?? ""}
            onSave={fontFamily("terminal.fontFamily")}
          />
          <Row label="Cursor" at="terminal.cursorStyle">
            <select
              aria-label="Cursor"
              value={s.terminal.cursorStyle ?? "block"}
              onChange={(e) => void put("terminal.cursorStyle", e.target.value as CursorStyle)}
            >
              {CURSOR_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Row>
          <Check
            label="Blinking cursor"
            at="terminal.cursorBlink"
            value={s.terminal.cursorBlink ?? true}
            onSave={(v) => void put("terminal.cursorBlink", v)}
          />
          <Field
            label="Scrollback lines"
            hint="Per terminal, at most 100 000"
            more="About 2.3 MB per 1 000 lines of a wide terminal. A project in the background for 10 minutes keeps 5 000."
            kind="number"
            min={0}
            max={100_000}
            at="terminal.scrollback"
            value={String(s.terminal.scrollback)}
            onSave={num("terminal.scrollback")}
          />
          <Check
            label="Give the typing focus back to the terminal"
            hint="After a click on a widget, a button, a tab or the statusbar"
            more="Not after a click in a text field, Documents or the Explorer."
            at="terminal.focusReturn"
            value={s.terminal.focusReturn}
            onSave={(v) => void put("terminal.focusReturn", v)}
          />
        </Sub>
      );
    case "explorer":
      // SET-11: the left panel is "the Explorer" everywhere (its toggle, its keys); its tree is the Files tab.
      return (
        <Sub id="settings-explorer" title="Explorer">
          <Check
            label="Show excluded files"
            hint="Dimmed in the Files tab; found by search and Quick open"
            at="explorer.showExcluded"
            value={s.explorer.showExcluded}
            onSave={(v) => void put("explorer.showExcluded", v)}
          />
          <Check
            label="Show the .kodare folder"
            hint="In the Files tab, search and Quick open"
            more="Kodare's folder in each project: its settings and, in the Kodare layout, the AI workspace."
            at="explorer.showKodareFolder"
            value={s.explorer.showKodareFolder}
            onSave={(v) => void put("explorer.showKodareFolder", v)}
          />
          <Field
            label="Excluded patterns"
            hint="One glob per line, for every project"
            more="A project adds its own under Project › This project › Files and search."
            multiline
            at="explorer.exclude"
            value={s.explorer.exclude.join("\n")}
            onSave={(v) => put("explorer.exclude", lines(v))}
          />
        </Sub>
      );
    case "documents":
      // SET-11: the Documents settings together, the editor's font too (DEC-000040 `editor_font`), as the
      // terminals' font is under Terminals.
      return (
        <Sub id="settings-documents" title="Documents">
          {/* T-INV-73 (DOC-06, D-197): the editor's font, applied to open editors at once. */}
          <Field
            label="Editor font"
            hint="Empty: the system's monospace font"
            more={FONT_MORE.replace("{font}", '"JetBrains Mono", monospace')}
            at="documents.fontFamily"
            value={s.documents?.fontFamily ?? ""}
            onSave={fontFamily("documents.fontFamily")}
          />
          <Field
            label="Editor font size"
            kind="number"
            min={6}
            max={72}
            at="documents.fontSize"
            value={String(s.documents?.fontSize ?? 13)}
            onSave={num("documents.fontSize")}
          />
          {/* T-INV-73 (DOC-06, D-197): who mostly edits need not click Edit in every new tab. */}
          <Row
            label="Open text files in"
            hint="New tabs of plain text and code"
            more="Markdown, HTML, CSV, images and tree formats keep their own view."
            at="documents.defaultMode"
          >
            <select
              aria-label="Open text files in"
              value={s.documents?.defaultMode ?? "view"}
              onChange={(e) => void put("documents.defaultMode", e.target.value as TextMode)}
            >
              <option value="view">View (read-only)</option>
              <option value="edit">Edit</option>
            </select>
          </Row>
          {/* TASK-000090 (DEC-000042): files, diffs and histories in the Documents panel or the Documents window. */}
          <Row
            label="Open documents in"
            hint="Files, diffs and histories"
            more="Settings, decisions and tasks stay in the panel. A document open in one place opens there."
            at="documents.openIn"
          >
            <select
              aria-label="Open documents in"
              value={s.documents?.openIn ?? "panel"}
              onChange={(e) =>
                void put("documents.openIn", e.target.value === "window" ? "window" : "panel")
              }
            >
              <option value="panel">Documents panel</option>
              <option value="window">Documents window</option>
            </select>
          </Row>
          {/* T-INV-61 (DOC-02, D-197): how wide tabs are shown; files indented with tabs also indent by it. */}
          <Field
            label="Tab width"
            hint="Columns per tab (1–16)"
            more="Tab indents with what each file already uses."
            kind="number"
            min={1}
            max={16}
            at="documents.tabWidth"
            value={String(s.documents?.tabWidth ?? 4)}
            onSave={num("documents.tabWidth")}
          />
          {/* T-INV-35 (WA-08, D-097): the blame on the caret's line can be turned off. */}
          <Check
            label="Show Git blame on the caret's line"
            hint="Who last changed the line, when and why"
            more="In Edit and Raw; a click on it opens the commit."
            at="documents.inlineBlame"
            value={s.documents?.inlineBlame ?? true}
            onSave={(v) => void put("documents.inlineBlame", v)}
          />
          <KeepDrafts
            value={s.documents?.keepDrafts ?? false}
            onSave={(v) => void put("documents.keepDrafts", v)}
          />
        </Sub>
      );
    case "aiWorkspace":
      // The global default (REQ-AIW-02, F-M5-10): any value the settings reader takes (the backend checks it the
      // same way, `value_problem`); empty removes the key, so Kodare's default `workspace` applies.
      return (
        <>
          <Sub id="settings-ai-workspace-default" title="AI workspace">
            <Field
              label="Default folder"
              hint="For projects that name none; empty: workspace"
              more="Relative to each project (workspace, docs/ai) or outside it (../ai, ~/ai, an absolute path)."
              at="aiWorkspace.defaultDirectory"
              value={s.aiWorkspace.defaultDirectory}
              onSave={(v) => put("aiWorkspace.defaultDirectory", v.trim() === "" ? null : v.trim())}
            />
            {/* REQ-INT-07 (TASK-000071): off by default; an existing file is never changed by it. */}
            <Check
              label="Create KODARE.md and CLAUDE.md when a project opens"
              hint="Only where they do not exist"
              more="A file that is there is never changed without your look (Project › This project › Integration)."
              at="integration.autoInstall"
              value={s.integration?.autoInstall ?? false}
              onSave={(v) => void put("integration.autoInstall", v)}
            />
          </Sub>
          {/* TASK-000089: the decisions' and the tasks' settings in one subgroup (each was a subgroup of one row). */}
          <Sub id="settings-decisions-tasks" title="Decisions and tasks">
            {/* T-INV-50 (DEC-000014 `archive`): settled decisions leave decisions/ for decisions/archive/. */}
            <Field
              label="Archive decisions after (days)"
              hint="0: never (0–3650)"
              more={
                "An answered, withdrawn or superseded decision moves to decisions/archive/ when Claude Code marks it " +
                "used, otherwise this many days after its last event; History still shows it."
              }
              kind="number"
              min={0}
              max={3650}
              at="decisions.archiveAfterDays"
              value={String(s.decisions?.archiveAfterDays ?? 30)}
              onSave={num("decisions.archiveAfterDays")}
            />
            {/* T-DEC-07 (DEC-000014 `tell_claude` = auto): the line typed into an idle Claude Code after an answer. */}
            <Check
              label="Tell Claude Code when you answer a decision"
              hint="One line in its prompt, once it is idle"
              more={
                "After you answer or correct a decision (or Claude's proposal is accepted), Kodare types one line " +
                'such as "Kodare: DEC-000012 answered — read it with `kodare-decision show DEC-000012`." into the ' +
                "project's Claude Code terminal, only once Claude Code is idle with nothing typed in its prompt."
              }
              at="decisions.tellClaude"
              value={s.decisions?.tellClaude ?? true}
              onSave={(v) => void put("decisions.tellClaude", v)}
            />
            {/* TASK-000050: done tasks leave tasks/ for tasks/archive/. */}
            <Field
              label="Archive done tasks after (days)"
              hint="0: never (0–3650)"
              more={
                "A task that has been done this many days (since its last change) moves to tasks/archive/; the Tasks " +
                "tab's Archived list still shows it. A done task's menu archives it at once."
              }
              kind="number"
              min={0}
              max={3650}
              at="tasks.archiveAfterDays"
              value={String(s.tasks?.archiveAfterDays ?? 30)}
              onSave={num("tasks.archiveAfterDays")}
            />
          </Sub>
        </>
      );
    case "updates":
      return (
        <Sub id="settings-updates" title="Updates">
          {updates}
        </Sub>
      );
    case "rendering":
      return <RenderingSettings value={s.rendering?.safe ?? false} put={put} />;
    case "system":
      // DEC-000040 `system_group`: two seldom changed choices of the system in one subgroup.
      return (
        <Sub id="settings-system" title="System">
          {updates}
          <SafeRendering value={s.rendering?.safe ?? false} put={put} />
        </Sub>
      );
    case "claude":
      // DEC-000040 `readonly_rows`: claude.path and claude.autoInstall run programs (D-077) and are changed by hand;
      // Claude Code CLI shows the program in use.
      return (
        <>
          <Sub id="settings-claude-general" title="Start">
            <Check
              label="Start Claude Code in the upper terminal"
              at="claude.autoStart"
              value={s.claude.autoStart}
              onSave={(v) => void put("claude.autoStart", v)}
            />
            <Check
              label="Continue from the worklog when it starts"
              at="claude.resumeFromWorklog"
              value={s.claude.resumeFromWorklog}
              onSave={(v) => void put("claude.resumeFromWorklog", v)}
            />
          </Sub>
          {/* T-INV-19 (DEC-000014): opt-in; the project tab's marker and the statusbar say it either way. */}
          <Sub id="settings-claude-waiting" title="When Claude Code waits for you">
            <Check
              label="Desktop notification when Claude Code asks or waits for you"
              hint="Only while Kodare is not focused"
              more="At most one per project every 30 s."
              at="claude.notifyWaiting"
              value={s.claude.notifyWaiting}
              onSave={(v) => void put("claude.notifyWaiting", v)}
            />
          </Sub>
        </>
      );
    case "agents":
      // DEC-000040 `agents_refresh`: only the focused interval; claude.pollUnfocusedSeconds is changed by hand.
      return (
        <Field
          label="Agents refresh (seconds)"
          hint="While Kodare is focused; 5–3600"
          more={`While Kodare is not focused: every ${s.claude.pollUnfocusedSeconds} s (claude.pollUnfocusedSeconds in settings.json, changed by hand).`}
          kind="number"
          min={5}
          max={3600}
          at="claude.pollSeconds"
          value={String(s.claude.pollSeconds)}
          onSave={num("claude.pollSeconds")}
        />
      );
  }
}

/**
 * The keyboard shortcuts (D-108): one row per action with its keys; the field records the next key press (the
 * App's shortcuts are not run while it has the focus), Esc leaves it as it was, Backspace turns the shortcut off,
 * Reset puts the default back. A key used by two actions is said. A key without Ctrl, Alt or Meta (other than F1–F24)
 * is not taken: it would be taken from every terminal and text field (SET-04); the row says so. An action that is off
 * by default with suggested keys (the decision shortcuts, T-INV-48) offers "Use <keys>". Folded (DEC-000040
 * `shortcuts`): only the changed ones, the ones off with suggested keys and the ones whose keys clash are shown; the
 * rest are behind "Show all".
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
  const [all, setAll] = useState(false);
  const bindings = { ...DEFAULT_SHORTCUTS, ...pickShortcuts(overrides) };
  const write = (next: Record<string, string>, at: string) => {
    onState({ kind: "saving" }, at);
    void save("keyboard.shortcuts", next).then((s) => onState(s, at));
  };
  const set = (id: ShortcutId, keys: string | null) => {
    const next = { ...overrides };
    if (keys === null || keys === DEFAULT_SHORTCUTS[id]) delete next[id];
    else next[id] = keys;
    write(next, shortcutAt(id));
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
  // Off with suggested keys (T-INV-48: the decision shortcuts): offered with one click, unless taken.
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
      {!all && (
        <p className="settings__note">
          {shown.length === 0
            ? "All at their defaults."
            : "The changed ones and the suggested; Show all lists every action."}
        </p>
      )}
      {shown.map((id) => {
        const clash = clashOf(id);
        const suggested = suggestedOf(id);
        const suggestedFree = suggested !== undefined && !used.has(suggested);
        return (
          <Row
            key={id}
            label={SHORTCUT_NAMES[id]}
            hint={
              clash.length > 0
                ? `Also used for: ${clash.map((c) => SHORTCUT_NAMES[c]).join(", ")}`
                : suggested !== undefined
                  ? `Off by default; suggested: ${suggested}${suggestedFree ? "" : " (already used)"}`
                  : TERMINAL_KEEPS.has(id as ShortcutAction)
                    ? "Not in a terminal: there the shell gets the keys"
                    : DOCUMENT_ACTIONS.has(id as ShortcutAction)
                      ? "While Documents has the focus"
                      : undefined
            }
            at={shortcutAt(id)}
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
                  if (keys === null || keys === bindings[id]) return;
                  const problem = id === "selectProject" ? null : shortcutProblem(keys);
                  if (problem !== null)
                    return onState(
                      { kind: "failed", message: `Not taken: ${keys} ${problem}` },
                      shortcutAt(id),
                    );
                  set(id, keys);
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
              {suggested !== undefined && suggestedFree && (
                <button
                  type="button"
                  className="settings__keys-suggest"
                  aria-label={`Use ${suggested}: ${SHORTCUT_NAMES[id]}`}
                  onClick={() => set(id, suggested)}
                >
                  Use {suggested}
                </button>
              )}
            </span>
          </Row>
        );
      })}
      <div className="settings__actions">
        <button type="button" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show only the changed" : `Show all (${SHORTCUT_IDS.length})`}
        </button>
      </div>
    </Sub>
  );
}

/** Where a shortcut row's save outcome is said. */
const shortcutAt = (id: ShortcutId) => `keyboard.shortcuts.${id}`;

/** The overrides that name a shortcut. */
function pickShortcuts(
  overrides: Readonly<Record<string, string>>,
): Partial<Record<ShortcutId, string>> {
  const out: Partial<Record<ShortcutId, string>> = {};
  for (const id of SHORTCUT_IDS) if (typeof overrides[id] === "string") out[id] = overrides[id];
  return out;
}
