// Settings fields typed into but not saved yet. A field saves on blur or Enter, so closing the
// window with the caret still in one would lose the value: the close question asks about them with
// the documents.
import { createStore } from "zustand/vanilla";
import { without } from "../../state/perProject";

export type SettingsTab = "project" | "global";

export interface FieldDraft {
  projectId: string;
  /** Or the usage rules' own tab. */
  tab: SettingsTab | "usage-rules";
  label: string;
  /** The field's own save; false when the write was refused. */
  commit(): Promise<boolean>;
  focus(): void;
}

export const fieldDrafts = createStore<{ drafts: Readonly<Record<string, FieldDraft>> }>(() => ({
  drafts: {},
}));

export function setFieldDraft(key: string, draft: FieldDraft | null): void {
  const rest = without(fieldDrafts.getState().drafts, key);
  fieldDrafts.setState({ drafts: draft ? { ...rest, [key]: draft } : rest });
}

export function fieldDraftsOf(projectId: string): [string, FieldDraft][] {
  return Object.entries(fieldDrafts.getState().drafts).filter(([, d]) => d.projectId === projectId);
}

/** `id` is the heading's; `focus` also moves the keyboard focus there. */
interface SettingsSectionRequest {
  tab: SettingsTab;
  id: string;
  focus: boolean;
}

/** Asked for per project; the view clears each request once shown. */
export const settingsTabRequest = createStore<{
  want: Readonly<Record<string, SettingsTab>>;
  section: Readonly<Record<string, SettingsSectionRequest>>;
}>(() => ({ want: {}, section: {} }));

export function requestSettingsTab(
  projectId: string,
  tab: SettingsTab,
  section?: { id: string; focus?: boolean },
): void {
  const s = settingsTabRequest.getState();
  settingsTabRequest.setState({
    want: { ...s.want, [projectId]: tab },
    section: section
      ? { ...s.section, [projectId]: { tab, id: section.id, focus: section.focus ?? false } }
      : s.section,
  });
}

export function clearSettingsTabRequest(projectId: string): void {
  settingsTabRequest.setState({ want: without(settingsTabRequest.getState().want, projectId) });
}

export function clearSettingsSectionRequest(projectId: string): void {
  settingsTabRequest.setState({
    section: without(settingsTabRequest.getState().section, projectId),
  });
}
