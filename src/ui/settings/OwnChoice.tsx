// A setting of all projects that a project may set for itself. What lets Claude Code do more than
// the setting of all projects counts only while the project is trusted, and is said beside it.
import { Dropdown, type DropdownOption } from "../common/Dropdown";

const AS_ALL = "all";

export const UNTIL_TRUSTED = "Not used until trusted";

export function OwnChoice({
  own,
  all,
  options,
  onChange,
  ...name
}: {
  own: string | null;
  /** The setting of all projects, in words. */
  all: string;
  options: readonly DropdownOption<string>[];
  /** Null: as all projects. */
  onChange(value: string | null): void;
} & ({ label: string } | { labelledBy: string })) {
  return (
    <Dropdown
      {...name}
      value={own ?? AS_ALL}
      options={[{ value: AS_ALL, label: `As all projects (${all})` }, ...options]}
      onChange={(v) => onChange(v === AS_ALL ? null : v)}
    />
  );
}
