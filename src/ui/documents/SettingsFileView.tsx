// A change edits the tab's text at once; Save writes it. The file's text is untrusted: names,
// values and comments are text nodes.
import { useId, useMemo, useState } from "react";
import { Button } from "../common/Button";
import { visible } from "../../text/visible";
import { isOn, parseSettings, setValue, toggled, type SettingEntry } from "./settingsFile";

interface SettingsFileViewProps {
  name: string;
  text: string;
  editable: boolean;
  dirty: boolean;
  onChange(next: string): void;
  onSave(): void;
  onReset(): void;
  /** Absent: no backups here. */
  onRestoreBackup?: () => void;
}

/** A secret's value is not searched. */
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
          <Button
            aria-label={`Show ${label}`}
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
            Show
          </Button>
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
          onChange={(e) => setFilter(e.target.value)}
        />
        <span className="settings-file__count" role="status">
          {entries.length === doc.entries.length
            ? `${doc.entries.length} ${doc.entries.length === 1 ? "setting" : "settings"}`
            : `${entries.length} of ${doc.entries.length}`}
        </span>
        <Button kind="primary" disabled={!editable} aria-disabled={!dirty} onClick={onSave}>
          Save
        </Button>
        <Button disabled={!editable} aria-disabled={!dirty} onClick={onReset}>
          Reset
        </Button>
        {onRestoreBackup && (
          <Button disabled={!editable} onClick={onRestoreBackup}>
            Restore backup…
          </Button>
        )}
      </div>
      {!editable && <p className="documents__note">Read-only</p>}
      {doc.entries.length === 0 ? (
        <p className="documents__note">No settings</p>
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
