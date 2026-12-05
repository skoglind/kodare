// Settings › Project › Editor (TASK-000103, DEC-000049): the project's own indentation — tabs or spaces, and the
// width — over the global one (Settings › Global › Editor and documents). Shown as every setting a project may override
// (settings-review-2-plan §4.4): each row says "Default: …" (the global value) and, while the project sets its own,
// offers "Use the default", which removes the key. It is a convention of the code, so it is shareable: written to
// `.kodare/config.json` (committed with the project) unless this machine's `.kodare/settings.json` sets it, which then
// keeps it (Q2, D-147). Tab and Enter follow .editorconfig first, then what the file already uses, then this.
import { useStore } from "zustand";
import type { IndentWith, ProjectWritableSetting } from "../../ipc/types";
import { TAB_WIDTH_MAX, TAB_WIDTH_MIN } from "../documents/editorPrefs";
import {
  failedMessage,
  FieldInput,
  Row,
  Sub,
  type OnState,
  type SaveState,
} from "./GeneralSettings";
import type { ProjectSettingsServices } from "./ProjectSettings";
import { INDENT_ORDER, INDENT_WITH_LABELS, INDENT_WITH_VALUES } from "./indentText";

/** Where a save's outcome is said: apart from the Global tab's keys. */
export const PROJECT_INDENT_AT = "project:documents.indentWith";
export const PROJECT_TAB_WIDTH_AT = "project:documents.tabWidth";

const NO_OWN = { indentWith: null, tabWidth: null } as const;

export function ProjectIndentSettings({
  projectId,
  services,
  global,
  onState,
}: {
  projectId: string;
  services: ProjectSettingsServices;
  /** The global values: the default the project falls back to. */
  global: { indentWith: IndentWith; tabWidth: number };
  onState: OnState;
}) {
  const shared = useStore(services.store, (s) => s.byProject[projectId]?.shared ?? null);
  if (!shared) return null;
  // An older backend sends no indentation: nothing set.
  const own = shared.documents ?? NO_OWN;
  const write = async (
    key: Extract<ProjectWritableSetting, `documents.${string}`>,
    value: unknown,
    at: string,
  ): Promise<SaveState> => {
    onState({ kind: "saving" }, at);
    let state: SaveState;
    try {
      await services.write(
        projectId,
        [{ key, value }],
        services.store.getState().byProject[projectId]?.version ?? null,
      );
      state = { kind: "saved" };
    } catch (e) {
      state = { kind: "failed", message: failedMessage(e) };
    }
    onState(state, at);
    return state;
  };
  const saveWidth = (text: string): Promise<SaveState> => {
    const n = Number(text);
    if (text.trim() !== "" && Number.isInteger(n))
      return write("documents.tabWidth", n, PROJECT_TAB_WIDTH_AT);
    const state: SaveState = { kind: "failed", message: "Not saved: must be a whole number" };
    onState(state, PROJECT_TAB_WIDTH_AT);
    return Promise.resolve(state);
  };
  const where =
    "This project's choice is shared with it in .kodare/config.json unless this machine sets its own in " +
    ".kodare/settings.json.";
  return (
    <Sub id="settings-project-editor" title="Editor">
      <Row
        label="Indent with"
        hint={`Default: ${INDENT_WITH_LABELS[global.indentWith]}`}
        more={`${INDENT_ORDER} ${where}`}
        at={PROJECT_INDENT_AT}
      >
        <select
          aria-label="Indent with in this project"
          value={own.indentWith ?? global.indentWith}
          onChange={(e) =>
            void write("documents.indentWith", e.target.value as IndentWith, PROJECT_INDENT_AT)
          }
        >
          {INDENT_WITH_VALUES.map((v) => (
            <option key={v} value={v}>
              {INDENT_WITH_LABELS[v]}
            </option>
          ))}
        </select>
        {own.indentWith !== null && (
          <button
            type="button"
            aria-label="Indent with: use the default"
            onClick={() => void write("documents.indentWith", null, PROJECT_INDENT_AT)}
          >
            Use the default
          </button>
        )}
      </Row>
      <Row
        label="Tab width"
        hint={`Default: ${global.tabWidth}`}
        more={`Columns per tab, and spaces per level with Spaces (${TAB_WIDTH_MIN}–${TAB_WIDTH_MAX}). ${where}`}
        at={PROJECT_TAB_WIDTH_AT}
      >
        <FieldInput
          label="Tab width in this project"
          kind="number"
          min={TAB_WIDTH_MIN}
          max={TAB_WIDTH_MAX}
          className="settings__size"
          value={String(own.tabWidth ?? global.tabWidth)}
          onSave={saveWidth}
        />
        {own.tabWidth !== null && (
          <button
            type="button"
            aria-label="Tab width: use the default"
            onClick={() => void write("documents.tabWidth", null, PROJECT_TAB_WIDTH_AT)}
          >
            Use the default
          </button>
        )}
      </Row>
    </Sub>
  );
}
