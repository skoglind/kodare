import { useId, useState } from "react";
import type { ProjectWritableSetting } from "../../ipc/types";
import type { DropdownOption } from "../../ui/common/Dropdown";
import { Info } from "../../ui/common/Info";
import { createProjectAutosave } from "../../ui/settings/fields";
import { OwnChoice } from "../../ui/settings/OwnChoice";
import type { ProjectSettingsServices } from "../../ui/settings/ProjectSettings";
import { ErrorLine } from "../../ui/common/loadStates";

/** The project's own value of a setting, in a widget. */
export function OwnRow<T extends string | number>({
  projectId,
  project,
  setting,
  label,
  info,
  own,
  all,
  options,
  valueOf,
  note,
}: {
  projectId: string;
  project: Pick<ProjectSettingsServices, "write">;
  setting: ProjectWritableSetting;
  label: string;
  info?: string;
  own: T | null;
  /** The setting of all projects, in words. */
  all: string;
  options: readonly DropdownOption<string>[];
  valueOf(option: string): T;
  note: string | null;
}) {
  const id = useId();
  const [error, setError] = useState<string | null>(null);
  const save = async (option: string | null) => {
    setError(null);
    const value = option === null ? null : valueOf(option);
    const state = await createProjectAutosave(project, projectId)(setting, value);
    if (state.kind === "failed") setError(state.message);
  };
  return (
    <>
      <div className="usage__row">
        <span id={id}>{label}</span>
        {info && <Info label={`About ${label.toLowerCase()}`} text={info} />}
        <OwnChoice
          labelledBy={id}
          own={own === null ? null : String(own)}
          all={all.toLowerCase()}
          options={options}
          onChange={(v) => void save(v)}
        />
      </div>
      {note && (
        <p className="widget__note" role="status">
          {note}
        </p>
      )}
      {error && <ErrorLine className="widget__note">{error}</ErrorLine>}
    </>
  );
}
