// After a refused write the field shows the file's value again.
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
  type FocusEvent,
  type ReactNode,
} from "react";
import { SuccessToast } from "./statusNote";
import { setFieldDraft, type FieldDraft } from "./fieldDrafts";
import { Button } from "../common/Button";
import { FieldNotesContext, useFieldNotes } from "../common/fieldNotes";
import { Info } from "../common/Info";
import { toIpcError } from "../../ipc/errors";
import type { EffectiveSettings, ProjectWritableSetting, WritableSetting } from "../../ipc/types";
import type { Change, SettingsWriters } from "../../state/settingsWriters";

export type SaveState =
  { kind: "idle" } | { kind: "saving" } | { kind: "saved" } | { kind: "failed"; message: string };

/** Said next to the control, so it names no key. */
export function failedMessage(e: unknown): string {
  const err = toIpcError(e);
  return err.kind === "Changed" ? `${err.message}.` : `Not saved: ${err.message}`;
}

/** Resolves to the outcome (never rejects). */
export const outcomeOf = (written: Promise<void>): Promise<SaveState> =>
  written.then(
    () => ({ kind: "saved" }),
    (e: unknown) => ({ kind: "failed", message: failedMessage(e) }),
  );

/** A function is asked when the write's turn comes: for a value made from the one before it. */
type Value = unknown | ((now: EffectiveSettings | null) => unknown);

const changeOf = <K extends string>(key: K, value: Value): Change<{ key: K; value: unknown }> =>
  typeof value === "function" ? (now) => [{ key, value: value(now) }] : [{ key, value }];

export const createAutosave =
  (services: { write: SettingsWriters["global"] }) =>
  (key: WritableSetting, value: Value): Promise<SaveState> =>
    outcomeOf(services.write(changeOf(key, value)));

export type Save = ReturnType<typeof createAutosave>;

export const createProjectAutosave =
  (services: { write: SettingsWriters["project"] }, projectId: string) =>
  (key: ProjectWritableSetting, value: Value): Promise<SaveState> =>
    outcomeOf(services.write(projectId, changeOf(key, value)));

/** `at` is the control its outcome is said beside. */
export async function withState(
  onState: OnState,
  at: string,
  run: () => Promise<SaveState>,
): Promise<SaveState> {
  onState({ kind: "saving" }, at);
  const state = await run();
  onState(state, at);
  return state;
}

/**
 * Said next to the control it belongs to (`at`, usually the key). One at a time: a new change
 * replaces it.
 */
export interface SaveStatus {
  at: string;
  state: SaveState;
}

export const SaveStatusContext = createContext<SaveStatus | null>(null);

export type OnState = (state: SaveState, at: string) => void;

/**
 * A write in progress shows nothing: it takes milliseconds, and "Saving…" would only flicker. "Saved."
 * is the toast where the app shows one.
 */
function SaveNote({ at, id }: { at: string; id: string }) {
  const status = useContext(SaveStatusContext);
  const toast = useContext(SuccessToast);
  const saved = status?.at === at && status.state.kind === "saved" ? status : null;
  useEffect(() => {
    if (saved && toast) toast("Saved.");
  }, [saved, toast]);
  if (!status || status.at !== at) return null;
  const s = status.state;
  if (s.kind === "idle" || s.kind === "saving" || (s.kind === "saved" && toast)) return null;
  return (
    <span
      className={`settings__status settings__row-status${s.kind === "failed" ? " error-line" : ""}`}
      role={s.kind === "failed" ? "alert" : "status"}
    >
      <span id={id}>{s.kind === "saved" ? "Saved." : s.message}</span>
    </span>
  );
}

export function Row({
  label,
  hint,
  info,
  at,
  live = false,
  children,
}: {
  label: string;
  /** A format one cannot guess, or what a wrong choice does. */
  hint?: string;
  /** Behind the label's (i). */
  info?: string;
  /** The key the row writes, or the keys of a row with two controls. */
  at?: string | readonly string[];
  /** The hint is a state that changes (role status). */
  live?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const status = useContext(SaveStatusContext);
  const keys = at === undefined ? [] : typeof at === "string" ? [at] : at;
  const refused = status?.state.kind === "failed" ? keys.indexOf(status.at) : -1;
  const describedBy =
    [hint && `${id}-hint`, refused >= 0 && `${id}-note-${refused}`].filter(Boolean).join(" ") ||
    undefined;
  const invalid = refused >= 0;
  const notes = useMemo(() => ({ describedBy, invalid }), [describedBy, invalid]);
  return (
    <div className="settings__row">
      <span className="settings__label">
        <span className="settings__label-line">
          {label}
          {info && <Info label={`About ${label}`} text={info} />}
        </span>
        {hint && (
          <span className="settings__hint" role={live ? "status" : undefined}>
            <span id={`${id}-hint`}>{hint}</span>
          </span>
        )}
      </span>
      <span className="settings__control">
        <FieldNotesContext.Provider value={notes}>{children}</FieldNotesContext.Provider>
      </span>
      {keys.map((key, i) => (
        <SaveNote key={key} at={key} id={`${id}-note-${i}`} />
      ))}
    </div>
  );
}

/** An input that is its row's control. */
export function RowInput(props: ComponentPropsWithoutRef<"input">) {
  return <input {...props} {...useFieldNotes()} />;
}

export function Check({
  label,
  hint,
  at,
  value,
  onSave,
}: {
  label: string;
  hint?: string;
  at?: string;
  value: boolean;
  onSave(v: boolean): void;
}) {
  return (
    <Row label={label} hint={hint} at={at}>
      <RowInput
        type="checkbox"
        aria-label={label}
        checked={value}
        onChange={(e) => onSave(e.target.checked)}
      />
    </Row>
  );
}

/**
 * Turning it off deletes every project's drafts, the last copy of unsaved text after a crash: it
 * asks first, with Cancel focused.
 */
export function KeepDrafts({ value, onSave }: { value: boolean; onSave(v: boolean): void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Check
        label="Keep drafts"
        hint="Unsaved text and half-written answers and comments, kept outside the project and back at the next start"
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
            Delete the drafts of every project? They cannot be restored.{" "}
            <Button
              kind="danger"
              onClick={() => {
                setAsking(false);
                onSave(false);
              }}
            >
              Delete drafts
            </Button>{" "}
            <Button autoFocus onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </span>
        </Row>
      )}
    </>
  );
}

/**
 * Saved on blur or Enter when changed. The window losing the focus is no blur of the field: a
 * half-typed value is never saved by it. A refused value is replaced by the file's, unless it was
 * edited meanwhile.
 */
export function Field({
  label,
  hint,
  at,
  ...input
}: {
  label: string;
  hint?: string;
  at?: string;
} & Omit<FieldInputProps, "label">) {
  return (
    <Row label={label} hint={hint} at={at}>
      <FieldInput label={label} {...input} />
    </Row>
  );
}

interface FieldInputProps {
  /** Also the close question's name for an unsaved value. */
  label: string;
  value: string;
  kind?: "text" | "number";
  min?: number;
  max?: number;
  multiline?: boolean;
  className?: string;
  placeholder?: string;
  onSave(v: string): void | Promise<SaveState>;
}

/** For a row with more than one input (a font and its size). */
export function FieldInput({
  label,
  value,
  kind = "text",
  min,
  max,
  multiline = false,
  className,
  placeholder,
  onSave,
}: FieldInputProps) {
  const [draft, setDraft] = useState(value);
  // The text last sent: when the stored value becomes it, words typed since stay.
  const sent = useRef<string | null>(null);
  useEffect(() => setDraft((d) => (sent.current === value && d !== value ? d : value)), [value]);
  /** A refusal puts the stored value back if the field still shows `text`. */
  const saveText = async (text: string, save: (v: string) => void | Promise<SaveState>) => {
    sent.current = text;
    const s = await save(text);
    if (s?.kind !== "failed") return true;
    setDraft((d) => (d === text ? latest.current.value : d));
    return false;
  };
  const commit = () => {
    if (draft !== value) void saveText(draft, onSave);
  };
  // A changed value not saved yet is known to the close question: Save all saves it, Show focuses
  // it.
  const key = useId();
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const latest = useRef({ draft, value, onSave });
  latest.current = { draft, value, onSave };
  useEffect(() => {
    const el = field.current;
    const projectId = el?.closest<HTMLElement>("[data-project-id]")?.dataset.projectId;
    const tab = el?.closest<HTMLElement>("[data-settings-tab]")?.dataset.settingsTab as
      FieldDraft["tab"] | undefined;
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
        return d === v ? Promise.resolve(true) : saveText(d, save);
      },
      focus: () => field.current?.focus(),
    });
  }, [key, draft, value, label]);
  useEffect(() => () => setFieldDraft(key, null), [key]);
  const notes = useFieldNotes();
  const common = {
    ...notes,
    ref: field,
    "aria-label": label,
    className,
    placeholder,
    value: draft,
    onBlur: (e: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      // The window lost the focus: the field is still the focused element and gets it back with the
      // window.
      if (!document.hasFocus() && document.activeElement === e.currentTarget) return;
      commit();
    },
  };
  return multiline ? (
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
  );
}

/** The non-empty, trimmed lines. */
export const lines = (s: string) =>
  s
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l !== "");

/**
 * `info` is behind the title's (i). `nested`: a part of another subgroup, with a smaller heading
 * and no card of its own.
 */
export function Sub({
  id,
  title,
  info,
  nested = false,
  children,
}: {
  id: string;
  title: string;
  info?: string;
  nested?: boolean;
  children: ReactNode;
}) {
  const Heading = nested ? "h5" : "h4";
  return (
    <section
      className={nested ? "settings__sub settings__sub--nested" : "settings__sub"}
      aria-labelledby={id}
    >
      <div className="settings__sub-head">
        <Heading id={id} className="settings__subtitle">
          {title}
        </Heading>
        {info && <Info label={`About ${title}`} text={info} />}
      </div>
      {children}
    </section>
  );
}
