// The Settings view of a settings file (TASK-000030, REQ-DOC-24): one row per setting — its name, an input fitting the
// value (on/off, number, path, text), the comment above it as its description — grouped by section, with a filter.
// A change edits the tab's text at once (the tab becomes unsaved, as in Edit), written by Save (with the backup every
// save keeps, REQ-DOC-25; "Restore backup…" brings one back) or dropped by Reset. Only the value's characters change in the file (settingsFile.ts).
// Values whose names look secret are masked until shown. The file's text stays untrusted: names, values and comments
// are text nodes.
import { useId, useMemo, useState } from "react";
import { visible } from "../../widgets/git/visible";
import { isOn, parseSettings, setValue, toggled, type SettingEntry } from "./settingsFile";

export interface SettingsFileViewProps {
  name: string;
  /** The tab's text now (unsaved changes included). */
  text: string;
  /** The text can be changed (an editable text file). */
  editable: boolean;
  dirty: boolean;
  onChange(next: string): void;
  onSave(): void;
  onReset(): void;
  /** Opens "Restore backup…" (REQ-DOC-25): a backup's text comes in as unsaved edits. Absent: no backups here. */
  onRestoreBackup?: () => void;
}

/** Whether `entry` matches the filter (its name, value unless secret, description or section). */
function matches(entry: SettingEntry, filter: string): boolean {
  const f = filter.trim().toLowerCase();
  if (f === "") return true;
  return [entry.key, entry.secret ? "" : entry.value, entry.description, entry.section ?? ""].some(
    (s) => s.toLowerCase().includes(f),
  );
}

export function SettingsFileView({
  name,
  text,
  editable,
  dirty,
  onChange,
  onSave,
  onReset,
  onRestoreBackup,
}: SettingsFileViewProps) {
  const doc = useMemo(() => parseSettings(text), [text]);
  const [filter, setFilter] = useState("");
  const [shown, setShown] = useState<ReadonlySet<number>>(new Set());
  const filterId = useId();
  const entries = doc.entries.filter((e) => matches(e, filter));
  const groups: { section: string | null; entries: SettingEntry[] }[] = [];
  for (const e of entries) {
    const last = groups.at(-1);
    if (last && last.section === e.section) last.entries.push(e);
    else groups.push({ section: e.section, entries: [e] });
  }
  const change = (entry: SettingEntry, value: string) => onChange(setValue(doc, entry, value));

  const input = (e: SettingEntry) => {
    const label = `${e.section ? `${e.section} › ` : ""}${e.key}`;
    if (e.kind === "bool")
      return (
        <input
          type="checkbox"
          aria-label={label}
          checked={isOn(e.value)}
          disabled={!editable}
          onChange={() => change(e, toggled(e.value))}
        />
      );
    const masked = e.secret && !shown.has(e.line);
    return (
      <span className="settings-file__value">
        <input
          type={masked ? "password" : "text"}
          inputMode={e.kind === "number" ? "decimal" : undefined}
          className={`settings-file__input settings-file__input--${e.kind}`}
          aria-label={label}
          value={e.value}
          readOnly={!editable}
          spellCheck={false}
          autoComplete="off"
          onChange={(ev) => change(e, ev.target.value)}
        />
        {e.secret && (
          <button
            type="button"
            className="settings-file__show"
            aria-pressed={!masked}
            onClick={() =>
              setShown((s) => {
                const next = new Set(s);
                if (next.has(e.line)) next.delete(e.line);
                else next.add(e.line);
                return next;
              })
            }
          >
            {masked ? "Show" : "Hide"}
          </button>
        )}
      </span>
    );
  };

  return (
    <div className="settings-file" aria-label={`Settings in ${visible(name)}`} role="region">
      <div className="settings-file__bar">
        <label htmlFor={filterId}>Filter</label>
        <input
          id={filterId}
          type="search"
          value={filter}
          placeholder="Name, value or description"
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="settings-file__count" role="status">
          {entries.length === doc.entries.length
            ? `${doc.entries.length} ${doc.entries.length === 1 ? "setting" : "settings"}`
            : `${entries.length} of ${doc.entries.length}`}
        </span>
        <button type="button" disabled={!editable || !dirty} onClick={onSave}>
          Save
        </button>
        <button type="button" disabled={!editable || !dirty} onClick={onReset}>
          Reset
        </button>
        {onRestoreBackup && (
          <button type="button" disabled={!editable} onClick={onRestoreBackup}>
            Restore backup…
          </button>
        )}
      </div>
      {!editable && (
        <p className="documents__note">
          This file is read-only here: its settings are shown, not changed.
        </p>
      )}
      {doc.entries.length === 0 ? (
        <p className="documents__note">
          No settings found in {visible(name)}: Edit shows the file as text.
        </p>
      ) : (
        groups.map((g, gi) => (
          <section
            key={`${gi}:${g.section ?? ""}`}
            className="settings-file__group"
            aria-label={g.section ? `[${visible(g.section)}]` : "Settings"}
          >
            {g.section !== null && (
              <h3 className="settings-file__section">[{visible(g.section)}]</h3>
            )}
            <dl className="settings-file__rows">
              {g.entries.map((e) => (
                <div key={e.line} className="settings-file__row">
                  <dt className="settings-file__key">
                    {visible(e.key)}
                    {e.description && (
                      <span className="settings-file__description">{visible(e.description)}</span>
                    )}
                  </dt>
                  <dd>{input(e)}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))
      )}
    </div>
  );
}
